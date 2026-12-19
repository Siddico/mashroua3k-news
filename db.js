// Mashrou3ak News - Firebase Database Service Layer (Resilient Edition)

const ARTICLES_CACHE_KEY = 'mashrou3ak_articles_cache_v1';
const CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days offline fallback retention

// Shared HTML escaping helper to prevent XSS in dynamic templates
window.escapeHtml = function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
};

const dbService = {
    db: null,
    auth: null,
    isInitialized: false,
    isConfigured: false,
    initError: null,
    _initPromise: null,
    _persistenceAttempted: false,
    _lastDataSource: 'none', // 'server' | 'firestore-cache' | 'local-cache' | 'fallback'

    // ----------------------------------------------------
    // Utilities: Date Parsing, Timeout, Serialization
    // ----------------------------------------------------
    toMillis(timestamp) {
        if (!timestamp) return 0;
        if (typeof timestamp === 'number') return Number.isFinite(timestamp) ? timestamp : 0;
        if (typeof timestamp.toMillis === 'function') return timestamp.toMillis();
        if (typeof timestamp.toDate === 'function') return timestamp.toDate().getTime();
        if (typeof timestamp === 'object' && typeof timestamp.seconds === 'number') {
            return (timestamp.seconds * 1000) + Math.floor((timestamp.nanoseconds || 0) / 1e6);
        }
        const parsed = new Date(timestamp).getTime();
        return Number.isFinite(parsed) ? parsed : 0;
    },

    parseDate(timestamp) {
        const ms = this.toMillis(timestamp);
        return ms > 0 ? new Date(ms) : null;
    },

    formatDate(timestamp, options) {
        const date = this.parseDate(timestamp);
        if (!date) return 'حديثاً';
        try {
            return date.toLocaleDateString('ar-EG', options || { year: 'numeric', month: 'long', day: 'numeric' });
        } catch (_) {
            return '';
        }
    },

    withTimeout(promise, ms = 10000, label = 'timeout') {
        let timer;
        const timeoutPromise = new Promise((_, reject) => {
            timer = setTimeout(() => {
                const err = new Error(`Request timed out after ${ms}ms (${label})`);
                err.code = 'deadline-exceeded';
                err.isNetworkError = true;
                reject(err);
            }, ms);
        });
        return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
    },

    isNetworkOrTransientError(err) {
        if (!err) return false;
        if (err.isNetworkError) return true;
        const code = String(err.code || '').toLowerCase();
        const msg = String(err.message || '').toLowerCase();
        return (
            code === 'unavailable' ||
            code === 'deadline-exceeded' ||
            code === 'cancelled' ||
            code === 'aborted' ||
            code === 'failed-precondition' ||
            msg.includes('offline') ||
            msg.includes('network') ||
            msg.includes('failed to fetch') ||
            msg.includes('timeout') ||
            msg.includes('client is offline')
        );
    },

    sortArticles(articles) {
        return [...articles].sort((a, b) => {
            const diff = this.toMillis(b.createdAt) - this.toMillis(a.createdAt);
            if (diff !== 0) return diff;
            return String(b.title || '').localeCompare(String(a.title || ''), 'ar');
        });
    },

    serializeArticle(article) {
        return {
            ...article,
            createdAt: this.toMillis(article.createdAt) || null,
            updatedAt: this.toMillis(article.updatedAt) || null
        };
    },

    saveCachedArticles(articles) {
        try {
            if (!Array.isArray(articles)) return;
            const payload = {
                savedAt: Date.now(),
                articles: articles.map(a => this.serializeArticle(a))
            };
            localStorage.setItem(ARTICLES_CACHE_KEY, JSON.stringify(payload));
        } catch (e) {
            console.warn('Could not persist articles cache:', e);
        }
    },

    getCachedArticles() {
        try {
            const raw = localStorage.getItem(ARTICLES_CACHE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed || !Array.isArray(parsed.articles)) return null;
            if (parsed.savedAt && Date.now() - parsed.savedAt > CACHE_TTL_MS) {
                return null;
            }
            return this.sortArticles(parsed.articles);
        } catch (e) {
            console.warn('Failed reading articles cache:', e);
            return null;
        }
    },

    upsertCachedArticle(article) {
        try {
            if (!article || !article.id) return;
            const existing = this.getCachedArticles() || [];
            const serialized = this.serializeArticle(article);
            const idx = existing.findIndex(a => a.id === article.id);
            if (idx >= 0) {
                existing[idx] = { ...existing[idx], ...serialized };
            } else {
                existing.unshift(serialized);
            }
            this.saveCachedArticles(this.sortArticles(existing));
        } catch (_) {
            // non-fatal
        }
    },

    removeCachedArticle(id) {
        try {
            const existing = this.getCachedArticles();
            if (!existing) return;
            this.saveCachedArticles(existing.filter(a => a.id !== id));
        } catch (_) {
            // non-fatal
        }
    },

    clearArticlesCache() {
        try {
            localStorage.removeItem(ARTICLES_CACHE_KEY);
        } catch (_) {}
    },

    // ----------------------------------------------------
    // Initialize Firebase (Safe & Idempotent)
    // ----------------------------------------------------
    hasValidConfig() {
        const config = window.MASHROU3AK_CONFIG;
        return !!(
            config &&
            config.firebase &&
            config.firebase.apiKey &&
            config.firebase.apiKey !== 'YOUR_API_KEY' &&
            config.firebase.projectId &&
            config.firebase.projectId !== 'YOUR_PROJECT_ID'
        );
    },

    init() {
        if (this.isInitialized && this.db && this.auth) {
            return true;
        }

        this.isConfigured = this.hasValidConfig();
        if (!this.isConfigured) {
            console.warn('Firebase config is incomplete or missing. Run Setup Wizard in Admin dashboard.');
            this.isInitialized = false;
            return false;
        }

        try {
            if (typeof firebase === 'undefined' || !firebase.firestore || !firebase.auth) {
                this.isInitialized = false;
                return false;
            }

            if (firebase.apps.length === 0) {
                firebase.initializeApp(window.MASHROU3AK_CONFIG.firebase);
            }

            this.db = firebase.firestore();
            this.auth = firebase.auth();

            // Crucial for weak/restricted mobile & campus networks where WebChannel stalls
            try {
                this.db.settings({
                    experimentalAutoDetectLongPolling: true,
                    merge: true
                });
            } catch (settingsErr) {
                console.warn('Firestore settings warning:', settingsErr);
            }

            // Enable multi-tab offline persistence once
            if (!this._persistenceAttempted) {
                this._persistenceAttempted = true;
                this.db.enablePersistence({ synchronizeTabs: true }).catch(err => {
                    if (err.code === 'failed-precondition') {
                        console.warn('Firestore offline persistence: Multiple tabs open or unsupported state.');
                    } else if (err.code === 'unimplemented') {
                        console.warn('Firestore offline persistence: Browser does not support IndexedDB persistence.');
                    }
                });
            }

            this.isInitialized = true;
            this.initError = null;
            return true;
        } catch (e) {
            console.error('Error initializing Firebase:', e);
            this.initError = e;
            this.isInitialized = false;
            return false;
        }
    },

    // Always await this before checking isInitialized to avoid SDK load race conditions
    ready(maxWaitMs = 7000) {
        if (this.isInitialized) return Promise.resolve(true);
        if (!this.hasValidConfig()) {
            this.isConfigured = false;
            return Promise.resolve(false);
        }
        this.isConfigured = true;
        if (this._initPromise) return this._initPromise;

        this._initPromise = new Promise(resolve => {
            const started = Date.now();
            const attempt = () => {
                if (this.init()) {
                    resolve(true);
                    return;
                }
                if (Date.now() - started >= maxWaitMs) {
                    console.warn('Firebase SDK wait timed out after', maxWaitMs, 'ms');
                    this._initPromise = null;
                    resolve(false);
                    return;
                }
                setTimeout(attempt, 100);
            };
            attempt();
        });

        return this._initPromise;
    },

    // ----------------------------------------------------
    // Authentication
    // ----------------------------------------------------
    login(email, password) {
        return this.ready().then(ok => {
            if (!ok) return Promise.reject(new Error('Firebase not initialized'));
            return this.auth.signInWithEmailAndPassword(email, password);
        });
    },

    logout() {
        if (!this.isInitialized || !this.auth) return Promise.resolve();
        return this.auth.signOut();
    },

    onAuthStateChanged(callback) {
        if (!this.isInitialized) {
            this.ready().then(ok => {
                if (!ok) {
                    callback(null);
                    return;
                }
                this.auth.onAuthStateChanged(callback);
            });
            return () => {};
        }
        return this.auth.onAuthStateChanged(callback);
    },

    getCurrentUser() {
        return this.isInitialized && this.auth ? this.auth.currentUser : null;
    },

    // ----------------------------------------------------
    // Firestore REST API Helpers (Bypasses WebChannel stalls)
    // ----------------------------------------------------
    getRestBaseUrl() {
        const cfg = window.MASHROU3AK_CONFIG && window.MASHROU3AK_CONFIG.firebase;
        if (!cfg || !cfg.projectId || cfg.projectId === 'YOUR_PROJECT_ID') return null;
        return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/(default)/documents`;
    },

    decodeFirestoreValue(val) {
        if (!val || typeof val !== 'object') return null;
        if ('stringValue' in val) return val.stringValue;
        if ('integerValue' in val) return parseInt(val.integerValue, 10);
        if ('doubleValue' in val) return Number(val.doubleValue);
        if ('booleanValue' in val) return Boolean(val.booleanValue);
        if ('nullValue' in val) return null;
        if ('timestampValue' in val) {
            const ms = new Date(val.timestampValue).getTime();
            return Number.isFinite(ms) ? ms : null;
        }
        if ('arrayValue' in val) {
            return (val.arrayValue.values || []).map(v => this.decodeFirestoreValue(v));
        }
        if ('mapValue' in val) {
            const obj = {};
            const fields = val.mapValue.fields || {};
            for (const k of Object.keys(fields)) {
                obj[k] = this.decodeFirestoreValue(fields[k]);
            }
            return obj;
        }
        if ('referenceValue' in val) return val.referenceValue;
        return null;
    },

    decodeFirestoreDoc(doc) {
        if (!doc || !doc.name) return null;
        const parts = doc.name.split('/');
        const id = parts[parts.length - 1];
        const fields = doc.fields || {};
        const data = { id };
        for (const k of Object.keys(fields)) {
            data[k] = this.decodeFirestoreValue(fields[k]);
        }
        return data;
    },

    async _fetchJsonWithTimeout(url, timeoutMs = 10000) {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        let timer;
        if (controller) {
            timer = setTimeout(() => controller.abort(), timeoutMs);
        }
        try {
            const res = await fetch(url, {
                method: 'GET',
                cache: 'no-store',
                signal: controller ? controller.signal : undefined
            });
            return res;
        } finally {
            if (timer) clearTimeout(timer);
        }
    },

    async fetchArticlesViaRest(timeoutMs = 10000) {
        const base = this.getRestBaseUrl();
        if (!base) throw new Error('Missing Firebase projectId');

        const all = [];
        let pageToken = '';
        let safety = 0;

        do {
            safety++;
            const query = pageToken
                ? `?pageSize=100&pageToken=${encodeURIComponent(pageToken)}`
                : '?pageSize=100';
            const res = await this._fetchJsonWithTimeout(`${base}/articles${query}`, timeoutMs);
            if (!res.ok) {
                const err = new Error(`REST HTTP ${res.status}`);
                err.status = res.status;
                throw err;
            }
            const json = await res.json();
            if (Array.isArray(json.documents)) {
                for (const d of json.documents) {
                    const decoded = this.decodeFirestoreDoc(d);
                    if (decoded) all.push(decoded);
                }
            }
            pageToken = json.nextPageToken || '';
        } while (pageToken && safety < 10);

        const sorted = this.sortArticles(all);
        this.saveCachedArticles(sorted);
        this._lastDataSource = 'server';
        return sorted;
    },

    async fetchArticleByIdViaRest(id, timeoutMs = 10000) {
        const base = this.getRestBaseUrl();
        if (!base) throw new Error('Missing Firebase projectId');

        const res = await this._fetchJsonWithTimeout(`${base}/articles/${encodeURIComponent(id)}`, timeoutMs);
        if (res.status === 404) {
            const err = new Error('Article not found');
            err.isNotFound = true;
            throw err;
        }
        if (!res.ok) {
            const err = new Error(`REST HTTP ${res.status}`);
            err.status = res.status;
            throw err;
        }
        const json = await res.json();
        const data = this.decodeFirestoreDoc(json);
        if (!data) {
            const err = new Error('Article not found');
            err.isNotFound = true;
            throw err;
        }
        this.upsertCachedArticle(data);
        this._lastDataSource = 'server';
        return data;
    },

    // ----------------------------------------------------
    // Articles Operations (REST-first + SDK + Cache)
    // ----------------------------------------------------
    async _fetchArticlesFromServer(timeoutMs = 10000) {
        const snapshot = await this.withTimeout(
            this.db.collection('articles').get(),
            timeoutMs,
            'articles-sdk'
        );
        const articles = [];
        snapshot.forEach(doc => {
            articles.push({ id: doc.id, ...doc.data() });
        });
        const sorted = this.sortArticles(articles);
        this.saveCachedArticles(sorted);
        this._lastDataSource = 'server';
        return sorted;
    },

    async _fetchArticlesFromFirestoreCache() {
        if (!this.isInitialized || !this.db) return null;
        try {
            const snapshot = await this.db.collection('articles').get({ source: 'cache' });
            if (snapshot.empty) return null;
            const articles = [];
            snapshot.forEach(doc => {
                articles.push({ id: doc.id, ...doc.data() });
            });
            this._lastDataSource = 'firestore-cache';
            return this.sortArticles(articles);
        } catch (_) {
            return null;
        }
    },

    async getArticles(options = {}) {
        const {
            timeoutMs = 9500,
            forceServer = false,
            retries = 1
        } = options;

        const localCached = !forceServer ? this.getCachedArticles() : null;
        let lastErr = null;

        // 1. Ultra-fast HTTPS REST API read (immune to WebChannel stalls & adblockers!)
        if (this.hasValidConfig()) {
            for (let attempt = 0; attempt <= retries; attempt++) {
                try {
                    return await this.fetchArticlesViaRest(attempt === 0 ? timeoutMs : timeoutMs + 3000);
                } catch (err) {
                    lastErr = err;
                    console.warn(`Articles REST fetch attempt ${attempt + 1} failed:`, err);
                    if (attempt < retries) {
                        await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
                    }
                }
            }
        }

        // 2. Fallback to Firebase JS SDK
        const ok = await this.ready(forceServer ? 6000 : 4500);
        if (ok) {
            try {
                return await this._fetchArticlesFromServer(timeoutMs);
            } catch (err) {
                lastErr = err;
                console.warn('Articles SDK fetch fallback failed:', err);
            }
        }

        if (!this.hasValidConfig()) {
            this._lastDataSource = 'fallback';
            return this.getFallbackArticles();
        }

        // 3. Fallback to Firestore offline cache
        const firestoreCached = await this._fetchArticlesFromFirestoreCache();
        if (firestoreCached && firestoreCached.length > 0) {
            return firestoreCached;
        }

        // 4. Fallback to localStorage cache (fresh or stale)
        if (localCached && localCached.length > 0) {
            this._lastDataSource = 'local-cache';
            return localCached;
        }

        try {
            const raw = localStorage.getItem(ARTICLES_CACHE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && Array.isArray(parsed.articles) && parsed.articles.length > 0) {
                    this._lastDataSource = 'local-cache';
                    return this.sortArticles(parsed.articles);
                }
            }
        } catch (_) {}

        throw lastErr || new Error('Failed to load articles');
    },

    async getArticleById(id, options = {}) {
        const { timeoutMs = 9500, retries = 1 } = options;

        if (!id || typeof id !== 'string') {
            const err = new Error('Article not found');
            err.isNotFound = true;
            throw err;
        }

        let lastErr = null;

        // 1. Ultra-fast HTTPS REST API read
        if (this.hasValidConfig()) {
            for (let attempt = 0; attempt <= retries; attempt++) {
                try {
                    const data = await this.fetchArticleByIdViaRest(id, attempt === 0 ? timeoutMs : timeoutMs + 3000);
                    // Increment views lazily in background once SDK is ready
                    this.ready(4000).then(ok => {
                        if (ok && navigator.onLine !== false) {
                            this.db.collection('articles').doc(id).update({
                                views: firebase.firestore.FieldValue.increment(1)
                            }).catch(() => {});
                        }
                    });
                    data.views = (Number(data.views) || 0) + 1;
                    return data;
                } catch (err) {
                    if (err.isNotFound) throw err;
                    lastErr = err;
                    console.warn(`Article REST fetch attempt ${attempt + 1} failed:`, err);
                    if (attempt < retries) {
                        await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
                    }
                }
            }
        }

        // 2. Fallback to Firebase JS SDK
        const ok = await this.ready(5000);
        if (ok) {
            const docRef = this.db.collection('articles').doc(id);
            try {
                const doc = await this.withTimeout(docRef.get(), timeoutMs, 'article-sdk');
                if (!doc.exists) {
                    const err = new Error('Article not found');
                    err.isNotFound = true;
                    throw err;
                }
                if (navigator.onLine !== false) {
                    docRef.update({
                        views: firebase.firestore.FieldValue.increment(1)
                    }).catch(() => {});
                }
                const data = { id: doc.id, ...doc.data() };
                data.views = (Number(data.views) || 0) + 1;
                this.upsertCachedArticle(data);
                this._lastDataSource = 'server';
                return data;
            } catch (err) {
                if (err.isNotFound) throw err;
                lastErr = err;
                console.warn('Article SDK fallback failed:', err);
            }

            try {
                const cachedDoc = await docRef.get({ source: 'cache' });
                if (cachedDoc.exists) {
                    this._lastDataSource = 'firestore-cache';
                    return { id: cachedDoc.id, ...cachedDoc.data() };
                }
            } catch (_) {}
        }

        if (!this.hasValidConfig()) {
            const fallback = this.getFallbackArticles().find(a => a.id === id);
            if (fallback) {
                this._lastDataSource = 'fallback';
                return fallback;
            }
            const err = new Error('Article not found');
            err.isNotFound = true;
            throw err;
        }

        // 3. Fallback to localStorage cache
        const localCached = this.getCachedArticles();
        const match = localCached ? localCached.find(a => a.id === id) : null;
        if (match) {
            this._lastDataSource = 'local-cache';
            return match;
        }

        const fallback = this.getFallbackArticles().find(a => a.id === id);
        if (fallback) {
            this._lastDataSource = 'fallback';
            return fallback;
        }

        throw lastErr || new Error('Failed to fetch article');
    },

    createArticle(articleData) {
        return this.ready().then(ok => {
            if (!ok) return Promise.reject(new Error('Firebase not initialized'));

            const timestamp = firebase.firestore.FieldValue.serverTimestamp();
            const data = {
                ...articleData,
                views: 0,
                commentsCount: 0,
                createdAt: timestamp,
                updatedAt: timestamp
            };

            return this.db.collection('articles').add(data).then(docRef => {
                this.upsertCachedArticle({
                    id: docRef.id,
                    ...articleData,
                    views: 0,
                    commentsCount: 0,
                    createdAt: Date.now(),
                    updatedAt: Date.now()
                });
                return docRef;
            });
        });
    },

    updateArticle(id, articleData) {
        return this.ready().then(ok => {
            if (!ok) return Promise.reject(new Error('Firebase not initialized'));

            const data = {
                ...articleData,
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            };

            return this.db.collection('articles').doc(id).update(data).then(() => {
                this.upsertCachedArticle({
                    id,
                    ...articleData,
                    updatedAt: Date.now()
                });
            });
        });
    },

    deleteArticle(id) {
        return this.ready().then(ok => {
            if (!ok) return Promise.reject(new Error('Firebase not initialized'));

            // Clean up comments sub-collection in background
            const commentsRef = this.db.collection('articles').doc(id).collection('comments');
            commentsRef.get().then(snapshot => {
                if (snapshot.empty) return;
                const batch = this.db.batch();
                snapshot.forEach(doc => batch.delete(doc.ref));
                return batch.commit();
            }).catch(err => console.warn('Error clearing article comments:', err));

            return this.db.collection('articles').doc(id).delete().then(() => {
                this.removeCachedArticle(id);
            });
        });
    },

    // ----------------------------------------------------
    // Comments Operations
    // ----------------------------------------------------
    getComments(articleId, callback, onError) {
        if (!this.isInitialized) {
            if (!this.isConfigured && articleId === 'default_brain_guard') {
                callback(this.getFallbackComments());
            } else {
                callback([]);
            }
            return () => {};
        }

        return this.db.collection('articles').doc(articleId).collection('comments')
            .orderBy('createdAt', 'desc')
            .onSnapshot(snapshot => {
                const comments = [];
                snapshot.forEach(doc => {
                    comments.push({ id: doc.id, ...doc.data() });
                });
                callback(comments);
            }, error => {
                console.error('Error listening to comments:', error);
                if (typeof onError === 'function') onError(error);
            });
    },

    addComment(articleId, commentData) {
        return this.ready().then(ok => {
            if (!ok) {
                if (!this.isConfigured) {
                    console.warn('Adding temporary local comment (Firebase offline)');
                    return Promise.resolve({ id: 'temp_' + Date.now(), ...commentData, createdAt: new Date() });
                }
                return Promise.reject(new Error('تعذر الاتصال بقاعدة البيانات لإرسال التعليق.'));
            }

            const timestamp = firebase.firestore.FieldValue.serverTimestamp();
            const data = {
                name: commentData.name.trim(),
                email: commentData.email.trim(),
                content: commentData.content.trim(),
                createdAt: timestamp
            };

            return this.db.collection('articles').doc(articleId).collection('comments').add(data)
                .then(docRef => {
                    this.db.collection('articles').doc(articleId).update({
                        commentsCount: firebase.firestore.FieldValue.increment(1)
                    }).catch(err => console.warn('Error updating comments count:', err));
                    return docRef;
                });
        });
    },

    // ----------------------------------------------------
    // Fallback Seed Data & Static Content
    // ----------------------------------------------------
    seedDefaultDataIfNeeded() {
        if (!this.isInitialized) return;

        this.db.collection('articles').limit(1).get({ source: 'server' }).then(snapshot => {
            if (snapshot.empty) {
                console.log('Database is empty. Seeding default article...');
                const seedArticles = this.getFallbackArticles();

                seedArticles.forEach(article => {
                    const id = article.id;
                    const cleanArticle = { ...article };
                    delete cleanArticle.id;

                    this.db.collection('articles').doc(id).set({
                        ...cleanArticle,
                        createdAt: firebase.firestore.Timestamp.now(),
                        updatedAt: firebase.firestore.Timestamp.now()
                    }).then(() => {
                        console.log(`Seeded article: ${cleanArticle.title}`);

                        const seedComments = this.getFallbackComments();
                        seedComments.forEach(comment => {
                            this.db.collection('articles').doc(id).collection('comments').add({
                                ...comment,
                                createdAt: firebase.firestore.Timestamp.now()
                            });
                        });
                    }).catch(err => console.error('Error seeding default article:', err));
                });
            }
        }).catch(err => {
            console.warn('Skipping seed check due to network/server error:', err);
        });
    },

    getFallbackArticles() {
        return [
            {
                id: "default_brain_guard",
                title: "طلاب كلية الحاسبات والذكاء الاصطناعي بجامعة بني سويف الأهلية يطورون «Brain Guard».. نظامًا ذكيًا للتنبؤ المبكر بمخاطر السكتات الدماغية",
                excerpt: "نجح فريق من طلاب كلية الحاسبات والذكاء الاصطناعي بجامعة بني سويف الأهلية في تطوير مشروع تخرج متميز بعنوان Brain Guard، وهو نظام ذكي يعتمد على الذكاء الاصطناعي وإنترنت الأشياء للتنبؤ المبكر بالسكتات الدماغية.",
                category: "أخبار التعليم",
                tags: ["مشروعات تخرج", "ذكاء اصطناعي", "أخبار التعليم"],
                author: "مشروعك نيوز",
                readTime: 4,
                imageUrl: "/assets/team_pose.jpg",
                imageCaption: "مبتكرو نظام «Brain Guard»",
                imageDesc: "أعضاء فريق المشروع بملابس التخرج الرسمية في الحرم الجامعي.",
                views: 0,
                commentsCount: 2,
                featured: true,
                content: `في إنجاز جديد يعكس قدرة طلاب كلية الحاسبات والذكاء الاصطناعي بجامعة بني سويف الأهلية على توظيف أحدث تقنيات الذكاء الاصطناعي في خدمة القطاع الطبي، نجح فريق من طلاب قسم المعلوماتية الطبية (Medical Informatics) في تطوير مشروع تخرج متميز بعنوان **Brain Guard**.

المشروع عبارة عن نظام ذكي متكامل يعتمد على تقنيات **الذكاء الاصطناعي (AI)**، و**إنترنت الأشياء (IoT)**، و**الأنظمة المدمجة (Embedded Systems)**، بهدف التنبؤ المبكر بمخاطر الإصابة بالسكتات الدماغية، ومتابعة الحالة الصحية للمرضى بصورة مستمرة، بما يدعم اتخاذ القرار الطبي في الوقت المناسب ويسهم في تحسين جودة الرعاية الصحية.

> **إشراف أكاديمي مميز:**
> جاء المشروع المتميز تحت إشراف **الدكتورة أميرة محيي الدين محمد** و **المهندس محمد جمال الدين** بكلية الحاسبات والذكاء الاصطناعي بجامعة بني سويف الأهلية، والذين قدموا الدعم العلمي والتوجيه التقني للفريق طوال فترة التطوير.

يعتمد **Brain Guard** على منظومة ذكية فريدة تجمع بين تحليل البيانات الطبية الموثوقة، والسجلات الصحية الإلكترونية (EHR)، والإشارات الحيوية المستخرجة لحظياً من أجهزة قابلة للارتداء. حيث تستخدم نماذج تعلم الآلة (Machine Learning) والتعلم العميق (Deep Learning) المتقدمة لتحليل عوامل الخطورة الصحية المتعددة والتنبؤ المبكر بإمكانية حدوث السكتة الدماغية قبل وقوعها بفترة كافية، مما يمنح الأطباء وعائلات المرضى فرصة ثمينة للتدخل الوقائي السريع وتقليل المضاعفات المحتملة.

### البنية التقنية والمميزات الذكية

*   **أجهزة إنترنت الأشياء والأنظمة المدمجة:** تطوير جهاز مدمج يعتمد على متحكم **ESP32** لمحاكاة جمع الإشارات الحيوية للمريض وإرسالها بشكل لحظي وآمن إلى الخادم السحابي.
*   **الذكاء الاصطناعي والتعلم العميق:** نماذج برمجية ذكية تقوم بتحليل البيانات الضخمة للمريض وربطها بالسجلات الطبية للتنبؤ الفوري بمخاطر السكتة الدماغية.
*   **تطبيق الهاتف الذكي (Flutter):** تطبيق متكامل يحتوي على واجهات مخصصة للطبيب والمريض، لمراقبة المؤشرات الحيوية بشكل فوري واستقبال التنبيهات العاجلة.
*   **مساعد طبي ذكي (AI Assistant):** مساعد افتراضي مدعوم بالذكاء الاصطناعي التوليدي مدمج بالتطبيق للإجابة عن الأسئلة الطبية وتوجيه المريض بالشكل الصحيح.
*   **تقنية التعرف الضوئي (OCR):** إمكانية مسح وقراءة المستندات الطبية المكتوبة والروشتات الورقية وتحويلها إلى بيانات رقمية داخل السجل الطبي للمريض.

ولم يقتصر المشروع على الجانب النظري أو النماذج الافتراضية، بل قدم منظومة عملية متكاملة تجمع بين البرمجيات والأجهزة الذكية بشكل متناغم وسلس. إذ يتيح التطبيق للأطباء أدوات متطورة لمتابعة قوائم المرضى، وتحليل تقاريرهم الدورية بشكل فوري، وتعديل الخطط العلاجية بناء على التنبيهات المستمرة، مما يضع التكنولوجيا الحديثة في قلب الرعاية الطبية الفعالة.

### سواعد الإنجاز - فريق العمل
طلاب متميزون من قسم المعلوماتية الطبية (Medical Informatics) بكلية الحاسبات والذكاء الاصطناعي:
1.  **محمد أحمد صديق**
2.  **أحمد محمد محمود**
3.  **أحمد بهاء الدين محمد**
4.  **بلال ربيع خليفة**
5.  **كريم أشرف حسني**

ويؤكد مشروع **Brain Guard** الإمكانات الكبيرة التي يمتلكها طلاب كلية الحاسبات والذكاء الاصطناعي بجامعة بني سويف الأهلية في تطوير حلول تكنولوجية مبتكرة تعالج تحديات صحية حقيقية، من خلال دمج الذكاء الاصطناعي، وإنترنت الأشياء، والأنظمة المدمجة، وتطبيقات الهواتف الذكية في منظومة واحدة، بما يعكس مستقبلًا واعدًا لتطبيقات الرعاية الصحية الذكية في مصر.`
            }
        ];
    },

    getFallbackComments() {
        return [
            {
                name: "أحمد علي",
                email: "ahmed@example.com",
                content: "ما شاء الله، مشروع متميز جداً وفخر لكلية الحاسبات والذكاء الاصطناعي! أتمنى لكم التوفيق والوصول لمراحل متقدمة وتطبيق هذا النظام عملياً في المستشفيات.",
                createdAt: new Date(Date.now() - 3600000 * 2)
            },
            {
                name: "د. منى محمود",
                email: "mona@example.com",
                content: "فكرة رائعة جداً، والدمج بين إنترنت الأشياء والتعلم العميق في القطاع الطبي هو المستقبل الحقيقي للرعاية الصحية. تحياتي للفريق المتميز والمشرفين الكرام.",
                createdAt: new Date(Date.now() - 3600000 * 24)
            }
        ];
    }
};

// Initialize immediately if SDK is already available, and also on DOMContentLoaded
window.dbService = dbService;
dbService.init();
document.addEventListener('DOMContentLoaded', () => {
    dbService.init();
});
