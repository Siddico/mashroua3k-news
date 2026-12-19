// Mashrou3ak News - Central Configuration File
// You can edit your Firebase and Cloudinary credentials here,
// or configure them dynamically from the Admin Panel Setup Wizard.

const MASHROU3AK_DEFAULT_CONFIG = {
    // ----------------------------------------------------
    // 1. Firebase Credentials
    // ----------------------------------------------------
    firebase: {
        apiKey: "AIzaSyCtiSrm0eV0pN56EtOFq0HI8MSlTTuM-Ec",
        authDomain: "mashrou3ak-news.firebaseapp.com",
        projectId: "mashrou3ak-news",
        storageBucket: "mashrou3ak-news.firebasestorage.app",
        messagingSenderId: "792157012297",
        appId: "1:792157012297:web:a9511e4b2b47307c5e5a98"
    },

    // ----------------------------------------------------
    // 2. Cloudinary Credentials (for image hosting)
    // ----------------------------------------------------
    cloudinary: {
        cloudName: "dcxuoxyh8",
        uploadPreset: "Mashrou3ak-news" // Make sure to use an UNSIGNED upload preset
    }
};

// Retrieve configuration, prioritizing valid localStorage updates
function isValidFirebaseConfig(fb) {
    return !!(
        fb &&
        typeof fb === 'object' &&
        typeof fb.apiKey === 'string' && fb.apiKey.trim() && fb.apiKey.trim() !== 'YOUR_API_KEY' &&
        typeof fb.projectId === 'string' && fb.projectId.trim() && fb.projectId.trim() !== 'YOUR_PROJECT_ID' &&
        typeof fb.authDomain === 'string' && fb.authDomain.trim() &&
        typeof fb.appId === 'string' && fb.appId.trim()
    );
}

function getMashrou3akConfig() {
    const savedConfig = localStorage.getItem('mashrou3ak_config');
    if (savedConfig) {
        try {
            const parsed = JSON.parse(savedConfig);
            if (parsed && isValidFirebaseConfig(parsed.firebase)) {
                return {
                    firebase: {
                        ...MASHROU3AK_DEFAULT_CONFIG.firebase,
                        ...parsed.firebase
                    },
                    cloudinary: {
                        ...MASHROU3AK_DEFAULT_CONFIG.cloudinary,
                        ...(parsed.cloudinary || {})
                    }
                };
            } else {
                console.warn('Ignoring incomplete mashrou3ak_config in localStorage; using default config.');
                localStorage.removeItem('mashrou3ak_config');
            }
        } catch (e) {
            console.error('Error parsing configuration from localStorage', e);
            localStorage.removeItem('mashrou3ak_config');
        }
    }
    return MASHROU3AK_DEFAULT_CONFIG;
}

// Global configuration variable
window.MASHROU3AK_CONFIG = getMashrou3akConfig();

// Save configuration helper (used by Admin Panel)
window.saveMashrou3akConfig = function(firebaseData, cloudinaryData) {
    const configToSave = {
        firebase: firebaseData,
        cloudinary: cloudinaryData
    };
    localStorage.setItem('mashrou3ak_config', JSON.stringify(configToSave));
    window.MASHROU3AK_CONFIG = configToSave;
    return true;
};

// Clear configuration helper
window.resetMashrou3akConfig = function() {
    localStorage.removeItem('mashrou3ak_config');
    window.MASHROU3AK_CONFIG = MASHROU3AK_DEFAULT_CONFIG;
    return true;
};
