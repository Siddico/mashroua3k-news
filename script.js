document.addEventListener('DOMContentLoaded', () => {
    const esc = (str) => (window.escapeHtml ? window.escapeHtml(str) : String(str ?? ''));

    // ---------------------------------------------------
    // 1. Light/Dark Mode Controller
    // ---------------------------------------------------
    const themeToggleBtn = document.getElementById('theme-toggle-btn');
    const currentTheme = localStorage.getItem('theme');

    if (currentTheme === 'dark') {
        document.body.classList.add('dark-theme');
    }

    if (themeToggleBtn) {
        themeToggleBtn.addEventListener('click', () => {
            document.body.classList.toggle('dark-theme');
            const theme = document.body.classList.contains('dark-theme') ? 'dark' : 'light';
            localStorage.setItem('theme', theme);
        });
    }

    // ---------------------------------------------------
    // 2. State & DOM Elements
    // ---------------------------------------------------
    let articlesList = [];
    let activeCategory = 'all';
    let searchQuery = '';
    let isFetching = false;

    const featuredContainer = document.getElementById('featured-article-container');
    const newsGridContainer = document.getElementById('news-grid-container');
    const trendingContainer = document.getElementById('trending-container');
    const breakingTicker = document.getElementById('breaking-ticker');
    const newsSectionTitle = document.getElementById('news-section-title');
    const networkBar = document.getElementById('network-status-bar');
    const networkText = document.getElementById('network-status-text');
    const networkRetryBtn = document.getElementById('network-retry-btn');
    const categoryLinks = document.querySelectorAll('.nav-links .nav-link:not(.btn-icon)');

    // Read ?category= from URL if arriving from an article page
    const urlParams = new URLSearchParams(window.location.search);
    const initialCategory = urlParams.get('category');
    if (initialCategory) {
        activeCategory = initialCategory;
        categoryLinks.forEach(l => {
            l.classList.toggle('active', l.getAttribute('data-category') === initialCategory);
        });
    }

    function setNetworkBanner(mode, message) {
        if (!networkBar || !networkText) return;
        if (!mode) {
            networkBar.classList.remove('visible', 'offline');
            return;
        }
        networkBar.classList.add('visible');
        networkBar.classList.toggle('offline', mode === 'offline');
        networkText.innerHTML = message;
    }

    if (networkRetryBtn) {
        networkRetryBtn.addEventListener('click', () => {
            initNewsPortal(true);
        });
    }

    // ---------------------------------------------------
    // 3. Resilient Article Fetching (Instant Cache + Fresh Sync)
    // ---------------------------------------------------
    function waitForDbService(maxWaitMs = 5000) {
        if (window.dbService) return Promise.resolve(window.dbService);
        return new Promise((resolve, reject) => {
            const start = Date.now();
            const timer = setInterval(() => {
                if (window.dbService) {
                    clearInterval(timer);
                    resolve(window.dbService);
                } else if (Date.now() - start >= maxWaitMs) {
                    clearInterval(timer);
                    reject(new Error('Database service failed to load'));
                }
            }, 80);
        });
    }

    async function initNewsPortal(isManualRetry = false) {
        if (isFetching) return;
        isFetching = true;

        if (isManualRetry && networkRetryBtn) {
            networkRetryBtn.disabled = true;
            networkRetryBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> جاري التحديث...';
        }

        try {
            const db = await waitForDbService();

            // 1. Instant Paint from localStorage cache (no waiting on weak internet!)
            if (articlesList.length === 0) {
                const cached = db.getCachedArticles();
                if (cached && cached.length > 0) {
                    articlesList = cached;
                    renderHomepage();
                }
            }

            // 2. Fresh fetch from Firebase (with built-in timeout + retry + offline fallback)
            const fresh = await db.getArticles({
                timeoutMs: 9500,
                retries: 1,
                forceServer: isManualRetry
            });

            articlesList = fresh;
            renderHomepage();

            if (db._lastDataSource === 'server') {
                setNetworkBanner(null);
            } else if (db._lastDataSource === 'firestore-cache' || db._lastDataSource === 'local-cache') {
                setNetworkBanner(
                    'offline',
                    '<i class="fa-solid fa-cloud-arrow-down"></i> تم عرض آخر نسخة محفوظة لضعف أو انقطاع الاتصال بالإنترنت.'
                );
            } else if (db._lastDataSource === 'fallback') {
                setNetworkBanner(null);
            }
        } catch (error) {
            console.error('Error loading articles:', error);
            if (articlesList.length > 0) {
                setNetworkBanner(
                    'offline',
                    '<i class="fa-solid fa-triangle-exclamation"></i> تعذر تحديث المقالات حالياً؛ يتم عرض النسخة المحفوظة.'
                );
            } else {
                showErrorMessage();
            }
        } finally {
            isFetching = false;
            if (networkRetryBtn) {
                networkRetryBtn.disabled = false;
                networkRetryBtn.innerHTML = '<i class="fa-solid fa-rotate-right"></i> تحديث الآن';
            }
        }
    }

    // Auto-refresh cleanly when internet returns
    window.addEventListener('online', () => {
        if (window.dbService && window.dbService._lastDataSource !== 'server') {
            initNewsPortal(true);
        }
    });

    function renderHomepage() {
        if (articlesList.length === 0) {
            showEmptyMessage();
            renderTicker();
            renderTrending();
            return;
        }

        renderTicker();
        filterAndRenderArticles();
        renderTrending();
    }

    // Render breaking news ticker from latest articles (seamless loop)
    function renderTicker() {
        if (!breakingTicker) return;
        const tickerArticles = articlesList.slice(0, 6);

        if (tickerArticles.length === 0) {
            breakingTicker.innerHTML = `<div class="ticker-item">مرحبا بكم في مشروعك نيوز! تابعونا لمعرفة أحدث الابتكارات.</div>`;
            return;
        }

        const itemsHtml = tickerArticles
            .map(art => `<div class="ticker-item"><a href="article.html?id=${encodeURIComponent(art.id)}">${esc(art.title)}</a></div>`)
            .join('');
        breakingTicker.innerHTML = itemsHtml + itemsHtml;
    }

    // Main filter logic for Search and Categories
    function filterAndRenderArticles() {
        let filtered = [...articlesList];

        if (activeCategory !== 'all') {
            filtered = filtered.filter(art => art.category === activeCategory);
        }

        if (searchQuery.trim() !== '') {
            const query = searchQuery.toLowerCase().trim();
            filtered = filtered.filter(art =>
                String(art.title || '').toLowerCase().includes(query) ||
                String(art.excerpt || '').toLowerCase().includes(query) ||
                String(art.content || '').toLowerCase().includes(query) ||
                String(art.category || '').toLowerCase().includes(query)
            );
        }

        if (newsSectionTitle) {
            if (activeCategory !== 'all') {
                newsSectionTitle.innerHTML = `<i class="fa-solid fa-folder-open"></i> تصنيف: ${esc(activeCategory)}`;
            } else if (searchQuery.trim() !== '') {
                newsSectionTitle.innerHTML = `<i class="fa-solid fa-magnifying-glass"></i> نتائج البحث عن: "${esc(searchQuery.trim())}"`;
            } else {
                newsSectionTitle.innerHTML = `<i class="fa-solid fa-newspaper"></i> أحدث الأخبار`;
            }
        }

        if (filtered.length === 0) {
            if (featuredContainer) featuredContainer.innerHTML = '';
            if (newsGridContainer) {
                newsGridContainer.innerHTML = `
                    <div class="state-card">
                        <i class="fa-solid fa-magnifying-glass" style="color: var(--text-muted);"></i>
                        <h2>لا توجد نتائج مطابقة</h2>
                        <p>عذراً، لم نجد أي مقالات تطابق خيارات البحث أو التصنيف الحالي.</p>
                        <button type="button" class="btn-primary" id="reset-filters-btn">عرض جميع المقالات</button>
                    </div>
                `;
                const resetBtn = document.getElementById('reset-filters-btn');
                if (resetBtn) {
                    resetBtn.addEventListener('click', () => {
                        activeCategory = 'all';
                        searchQuery = '';
                        const si = document.getElementById('search-input');
                        if (si) si.value = '';
                        categoryLinks.forEach(l => l.classList.toggle('active', l.getAttribute('data-category') === 'all'));
                        filterAndRenderArticles();
                    });
                }
            }
            return;
        }

        let featuredPost = null;
        let gridPosts = [];

        if (activeCategory === 'all' && searchQuery.trim() === '') {
            featuredPost = filtered.find(art => art.featured) || filtered[0];
            gridPosts = filtered.filter(art => art.id !== featuredPost.id);
        } else {
            featuredPost = null;
            gridPosts = filtered;
        }

        renderFeatured(featuredPost);
        renderGrid(gridPosts);
    }

    function renderFeatured(post) {
        if (!featuredContainer) return;
        if (!post) {
            featuredContainer.innerHTML = '';
            return;
        }

        const dateStr = formatArticleDate(post.createdAt);
        const excerptText = post.excerpt || (post.content ? String(post.content).substring(0, 160) + '...' : '');
        const imgUrl = post.imageUrl || '/assets/team_pose.jpg';

        featuredContainer.innerHTML = `
            <a href="article.html?id=${encodeURIComponent(post.id)}" class="featured-post-container">
                <div class="featured-post-img-wrap">
                    <img src="${esc(imgUrl)}" alt="${esc(post.title)}" class="featured-post-img" loading="eager" onerror="this.onerror=null;this.src='/assets/team_pose.jpg'">
                </div>
                <div class="featured-post-content">
                    <div class="tags-container" style="margin-bottom: 10px;">
                        <span class="tag-pill category-tag">${esc(post.category || 'عام')}</span>
                    </div>
                    <h1 class="featured-post-title">${esc(post.title)}</h1>
                    <p class="featured-post-excerpt">${esc(excerptText)}</p>
                    <div class="article-meta" style="border: none; padding: 0; background: transparent; margin: 0;">
                        <div class="meta-right">
                            <span class="meta-item"><i class="fa-solid fa-calendar-days"></i> ${esc(dateStr)}</span>
                            <span class="meta-item"><i class="fa-solid fa-clock"></i> ${esc(post.readTime || '3')} دقائق قراءة</span>
                            <span class="meta-item"><i class="fa-solid fa-eye"></i> ${Number(post.views) || 0}</span>
                        </div>
                    </div>
                </div>
            </a>
        `;
    }

    function renderGrid(posts) {
        if (!newsGridContainer) return;
        if (posts.length === 0) {
            newsGridContainer.innerHTML = `
                <div class="state-card">
                    <p style="margin-bottom: 0;">لا يوجد المزيد من الأخبار في هذا القسم حالياً.</p>
                </div>
            `;
            return;
        }

        newsGridContainer.innerHTML = posts.map(post => {
            const dateStr = formatArticleDate(post.createdAt);
            const excerptText = post.excerpt || (post.content ? String(post.content).substring(0, 100) + '...' : '');
            const imgUrl = post.imageUrl || '/assets/team_pose.jpg';
            const link = `article.html?id=${encodeURIComponent(post.id)}`;

            return `
                <article class="news-card-item">
                    <div class="news-card-img-wrap">
                        <a href="${link}">
                            <img src="${esc(imgUrl)}" alt="${esc(post.title)}" class="news-card-img" loading="lazy" onerror="this.onerror=null;this.src='/assets/team_pose.jpg'">
                        </a>
                    </div>
                    <div class="news-card-content">
                        <div class="tags-container" style="margin-bottom: 8px;">
                            <span class="tag-pill category-tag" style="font-size: 0.75rem; padding: 3px 10px;">${esc(post.category || 'عام')}</span>
                        </div>
                        <a href="${link}">
                            <h3 class="news-card-title">${esc(post.title)}</h3>
                        </a>
                        <p class="news-card-excerpt">${esc(excerptText)}</p>
                        <div class="news-card-meta">
                            <span><i class="fa-solid fa-calendar-days"></i> ${esc(dateStr)}</span>
                            <span><i class="fa-solid fa-eye"></i> ${Number(post.views) || 0}</span>
                        </div>
                    </div>
                </article>
            `;
        }).join('');
    }

    function renderTrending() {
        if (!trendingContainer) return;

        const trendingArticles = [...articlesList]
            .sort((a, b) => (Number(b.views) || 0) - (Number(a.views) || 0))
            .slice(0, 4);

        if (trendingArticles.length === 0) {
            trendingContainer.innerHTML = `<p class="empty-comments">لا تتوفر إحصاءات حالياً</p>`;
            return;
        }

        trendingContainer.innerHTML = trendingArticles.map(post => {
            const dateStr = formatArticleDate(post.createdAt);
            const imgUrl = post.imageUrl || '/assets/team_pose.jpg';
            return `
                <a href="article.html?id=${encodeURIComponent(post.id)}" class="sidebar-post-card">
                    <div class="post-thumb">
                        <img src="${esc(imgUrl)}" alt="${esc(post.title)}" loading="lazy" onerror="this.onerror=null;this.src='/assets/team_pose.jpg'">
                    </div>
                    <div class="post-info">
                        <h4>${esc(post.title)}</h4>
                        <span class="post-date"><i class="fa-solid fa-eye"></i> ${Number(post.views) || 0} مشاهدة • ${esc(dateStr)}</span>
                    </div>
                </a>
            `;
        }).join('');
    }

    function formatArticleDate(timestamp) {
        if (window.dbService && typeof window.dbService.formatDate === 'function') {
            return window.dbService.formatDate(timestamp);
        }
        if (!timestamp) return 'حديثاً';
        const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
        return isNaN(date.getTime()) ? 'حديثاً' : date.toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' });
    }

    function showErrorMessage() {
        const errorHtml = `
            <div class="state-card">
                <i class="fa-solid fa-wifi" style="color: #ef4444;"></i>
                <h2>تعذر جلب الأخبار حالياً</h2>
                <p>يبدو أن الاتصال بالإنترنت ضعيف أو منقطع. تأكد من اتصالك وحاول مرة أخرى.</p>
                <button type="button" id="error-retry-btn" class="btn-primary">
                    <i class="fa-solid fa-rotate-right"></i> إعادة المحاولة
                </button>
            </div>
        `;
        if (featuredContainer) featuredContainer.innerHTML = '';
        if (newsGridContainer) newsGridContainer.innerHTML = errorHtml;
        if (trendingContainer) trendingContainer.innerHTML = `<p class="empty-comments">تعذر التحميل</p>`;
        const retryBtn = document.getElementById('error-retry-btn');
        if (retryBtn) {
            retryBtn.addEventListener('click', () => {
                if (newsGridContainer) {
                    newsGridContainer.innerHTML = `
                        <div class="state-card">
                            <i class="fa-solid fa-spinner fa-spin" style="color: var(--primary-color);"></i>
                            <p style="margin-bottom:0;">جاري إعادة المحاولة...</p>
                        </div>
                    `;
                }
                initNewsPortal(true);
            });
        }
    }

    function showEmptyMessage() {
        if (featuredContainer) featuredContainer.innerHTML = '';
        if (newsGridContainer) {
            newsGridContainer.innerHTML = `
                <div class="state-card">
                    <i class="fa-regular fa-newspaper" style="color: var(--text-muted);"></i>
                    <h2>لا توجد مقالات حالياً</h2>
                    <p>سيتم نشر أحدث الأخبار والمشروعات قريباً.</p>
                </div>
            `;
        }
    }

    // ---------------------------------------------------
    // 4. Header Category Tabs Click Events
    // ---------------------------------------------------
    categoryLinks.forEach(link => {
        link.addEventListener('click', (e) => {
            e.preventDefault();

            categoryLinks.forEach(l => l.classList.remove('active'));
            link.classList.add('active');

            activeCategory = link.getAttribute('data-category') || 'all';

            searchQuery = '';
            const searchInput = document.getElementById('search-input');
            if (searchInput) searchInput.value = '';

            // Keep URL clean & shareable
            const newUrl = activeCategory === 'all'
                ? 'index.html'
                : `index.html?category=${encodeURIComponent(activeCategory)}`;
            window.history.replaceState({}, '', newUrl);

            filterAndRenderArticles();
        });
    });

    // Footer categories
    document.addEventListener('click', (e) => {
        if (e.target.classList.contains('footer-cat-link')) {
            const cat = e.target.getAttribute('data-category');
            const matchingLink = Array.from(categoryLinks).find(l => l.getAttribute('data-category') === cat);
            if (matchingLink) {
                window.scrollTo({ top: 0, behavior: 'smooth' });
                matchingLink.click();
            } else if (cat) {
                activeCategory = cat;
                categoryLinks.forEach(l => l.classList.remove('active'));
                window.scrollTo({ top: 0, behavior: 'smooth' });
                filterAndRenderArticles();
            }
        }
    });

    // ---------------------------------------------------
    // 5. Live Search Filter Control
    // ---------------------------------------------------
    const searchInput = document.getElementById('search-input');
    if (searchInput) {
        searchInput.addEventListener('input', (e) => {
            searchQuery = e.target.value;
            filterAndRenderArticles();
        });
    }

    // ---------------------------------------------------
    // 6. Initialize App Immediately
    // ---------------------------------------------------
    initNewsPortal(false);
});
