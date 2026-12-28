/* ==========================================================================
   Media Bar — réglages serveur + son des trailers + télécommande TV  (v17)
   Plateformes : LG webOS, Samsung Tizen, Amazon Fire TV (navigateur Silk, etc.)
   Fonctionne dans les apps Jellyfin web (webOS, Tizen) et dans les navigateurs.
   Syntaxe : ES5 uniquement (compatible vieux Chromium de TV).

   Sommaire : options · détection TV · outils communs · 0. Jellyfin Media Player
   · 1. réglages serveur · 2. démarrage de secours · 3. son des trailers
   · 4. pause hors écran · 5. télécommande TV
   · 6. clic en affichage TV · démarrage

   Diagnostic (console) : window.__mediabarTvDebug(), window.__mediabarPauseDebug()

   v14 : refactorisation (une seule minuterie périodique, une seule attente du
         Media Bar, moins de mesures à l'écran), correction du bouclier de
         démarrage sur les moteurs sans :focus-within (Chrome < 60).
   v15 : en affichage TV, un clic à la souris sur un bouton du slider déclenche
         son action au lieu de faire défiler la page.
   v16 : allègement du chargement sur TV.
         - En affichage TV, les trailers YouTube sont désactivés par défaut
           (option TRAILERS_ON_TV) : plus de lecteur YouTube chargé à l'accueil.
           Le son et la pause des trailers ne sont alors pas initialisés.
         - La pause hors écran n'utilise plus getComputedStyle ni
           getBoundingClientRect à chaque cycle (mises en page forcées) : la
           part visible vient d'un IntersectionObserver, et le test de
           recouvrement (elementFromPoint) ne s'exécute que si une vidéo joue.
         - Test de recouvrement toutes les 1 s au lieu de 500 ms.
         Le comportement sur ordinateur est inchangé (trailers activés).
   v17 : optimisation TV (LG webOS / clients peu puissants).
         - Classe budflix-tv posée immédiatement sur <html> quand TV_MODE = true.
         - Toutes les clés de configuration Media Bar sont définies dans
           SERVER_CONFIG (aucun réglage laissé au tableau de bord ou aux défauts).
         - Mise en veille complète des timers/intervalles/écouteurs hors accueil
           et pendant la lecture vidéo (route + OSD, pas juste <video>).
         - Ordre de démarrage TV sûr par défaut (rangées visibles tant que la
           Media Bar n'est pas détectée, fallback réduit à 6 s).
         - Détachement des écouteurs markUserMoved après le premier geste.
         - Add-on Netflin media-covers.min.css chargé dynamiquement par ce
           script uniquement hors TV (!TV_MODE). Dépendance : sur ordinateur,
           branding.css seul (sans ce script) ne charge plus media-covers.
   v18 : corrections de review.
         - Resynchronisation bornée (sans polling permanent) de syncTickTimer()
           si le retour sur #/home survient avant la fermeture complète de l'OSD.
         - Séparation entre enregistrement de la config Media Bar et relance
           structurelle (reset/bootstrap différé tant que l'accueil n'est pas actif).
         - initialFocus() suspendu hors accueil / en lecture et repris au retour.
         - onKeyDown et les autres gardes de navigation TV utilisent isHomeActive().
   ========================================================================== */
(function (window, document) {
  'use strict';

  /* Protection contre une double injection du script */
  if (window.__mediabarTvLoaded) return;
  window.__mediabarTvLoaded = true;
  window.__mediabarTvVersion = 18;

  /* ====================================================================== */
  /* Options                                                                 */
  /* ====================================================================== */
  var TRAILERS_ON_TV = false;      /* false = pas de trailers en affichage TV (recommandé) */
  var SOUND_ON_BY_DEFAULT = true;  /* son des trailers activé dès la première interaction */
  var TV_REMOTE_SUPPORT = true;    /* navigation à la télécommande (webOS, Tizen, Fire TV) */
  var FORCE_TV_REMOTE = false;     /* true = télécommande même hors TV (test dans Chrome) */
  var STARTUP_WATCHDOG = true;     /* relance le slider s'il n'apparaît pas sur l'accueil */
  var CUSTOM_TAB_FOCUS = true;     /* surbrillance des onglets/icône maison (false = style natif) */
  var TAG_JMP_CLIENT = true;       /* classe « client-jmp » sur <html> dans Jellyfin Media Player */
  var KEEP_INITIAL_FOCUS = true;   /* reprend le focus s'il retombe sur <body> au démarrage */
  var STARTUP_FOCUS_SHIELD = true; /* masque le focus visuel des rangées au démarrage */
  var SPATIAL_CAROUSEL_NAV = true; /* carrousel : position à l'écran (false = ordre du HTML) */
  var PAUSE_TRAILERS_WHEN_HIDDEN = true; /* pause si la barre est hors écran / recouverte */
  var PAUSE_VISIBLE_RATIO = 0.5;   /* pause sous 50 % de la barre visible */
  var RESUME_VISIBLE_RATIO = 0.6;  /* reprise au-dessus de 60 % */
  var COVER_CHECK_MS = 1000;       /* fréquence du test de recouvrement (ms) */
  var DEFAULT_FOCUS = 'home';      /* 'home' | 'homebutton' | 'carousel' | 'none' */
  var DEBUG = false;               /* messages [mediabar-tv] dans la console */
  var DEBUG_OVERLAY = false;       /* mêmes messages affichés à l'écran */

  /* ====================================================================== */
  /* Détection de l'affichage TV (avant la config, qui en dépend)            */
  /* ====================================================================== */
  /* TV réelle (webOS, Tizen, Fire TV), ou ?tv=true dans l'adresse (test sur
     ordinateur), ou classe layout-tv déjà posée sur <html>. */
  function detectTvMode() {
    var ua = navigator.userAgent || '';
    if (/Web0S|webOS|Tizen/i.test(ua) || /\bAFT[A-Z0-9]*\b/.test(ua)) return true;
    if (/[?&]tv=true/i.test(window.location.href)) return true;
    return document.documentElement.classList.contains('layout-tv');
  }

  var TV_MODE = detectTvMode();
  if (TV_MODE && document.documentElement && document.documentElement.classList) {
    document.documentElement.classList.add('budflix-tv');
  }
  var TRAILERS_ENABLED = TV_MODE ? TRAILERS_ON_TV : true;

  /* Add-on Netflin media-covers : chargé uniquement hors TV pour éviter
     container-type/cqw, :has(), text-shadow et les images .webp sur webOS. */
  function loadDesktopMediaCovers() {
    if (TV_MODE || !document.head) return;
    if (document.getElementById('budflix-media-covers')) return;
    var link = document.createElement('link');
    link.id = 'budflix-media-covers';
    link.rel = 'stylesheet';
    link.href = 'https://cdn.jsdelivr.net/gh/ahza-code/Netflin@v1.2.5/Theme/add-ons/media-covers.min.css';
    document.head.appendChild(link);
  }
  loadDesktopMediaCovers();

  /* Réglages imposés par le serveur (toutes les clés Media Bar centralisées ici) */
  var SERVER_CONFIG = {
    shuffleInterval: TV_MODE ? 18000 : 12000, /* durée d'une slide, en ms */
    retryInterval: 500,                       /* délai entre essais d'init */
    minSwipeDistance: 50,                     /* glissement min en px */
    loadingCheckInterval: 100,                /* fréquence vérif. écran de chargement */
    maxPlotLength: 360,                       /* limite texte du synopsis */
    maxItems: TV_MODE ? 3 : 5,                /* titres max (allégé sur TV) */
    maxMovies: 0,                             /* 0 = pas de quota */
    maxSeries: 0,
    libraries: [],                            /* [] = toutes ; sinon ['Films', 'Séries'] */
    trailerLibraries: [],                     /* [] = partout où les trailers sont activés */
    preloadCount: TV_MODE ? 0 : 1,            /* 0 slide préchargée sur TV */
    maxDots: 5,                               /* points de pagination max */
    mixTypesInFirst: 3,                       /* mélange films/séries au début */
    fadeTransitionDuration: TV_MODE ? 0 : 500,/* pas de fondu sur TV */
    slideAnimationEnabled: !TV_MODE,          /* pas de zoom Ken Burns sur TV */
    enableTrailers: TRAILERS_ENABLED,
    allowTrailersOnTouch: false,
    trailerAlternateCutTerms: [
      'sign language',
      'asl trailer',
      'audio description',
      'audio described',
      'described audio',
      'vertical'
    ],
    syncPageBackdrop: false,                  /* ne pas remplacer l'arrière-plan Jellyfin */
    youtubeApiLoadTimeoutMs: 8000,
    trailerStartDelayMs: 3500,
    trailerPlaybackWatchdogMs: 4000,
    trailerVolume: 50,
    trailerCaptions: false,
    touchLayoutMaxWidth: 767,
    showLoadingScreen: false,
    loadingScreenTimeoutMs: 10000,
    authWaitTimeoutMs: 30000,
    authFastPollIntervalMs: 30,
    authFastPollWindowMs: 8000,
    earlyStartFromStoredCredentials: true,
    useBlurHashPlaceholder: !TV_MODE,         /* désactivé sur TV */
    layout: 'classic',                        /* 'classic' | 'marquee' | 'plate' */
    plateLuminance: 0.035,
    plateAccentLuminance: 0.42,
    plateFallback: 'rgb(28 30 34)',
    plateAccentFallback: 'rgb(150 156 166)',
    plateSpecRows: 4,
    preferLocalTrailers: true,
    pauseOnHover: true,
    rememberOrderForSession: true,
    respectDataSaver: true,
    measureStartup: false,                    /* pas d'observateur global de mesure */
    enableSponsorBlock: false,

    /* Verrou : aucune personnalisation possible depuis le navigateur */
    lock: [
      'shuffleInterval', 'retryInterval', 'minSwipeDistance', 'loadingCheckInterval',
      'maxPlotLength', 'maxItems', 'maxMovies', 'maxSeries', 'libraries',
      'trailerLibraries', 'preloadCount', 'maxDots', 'mixTypesInFirst',
      'fadeTransitionDuration', 'slideAnimationEnabled', 'enableTrailers',
      'allowTrailersOnTouch', 'trailerAlternateCutTerms', 'syncPageBackdrop',
      'youtubeApiLoadTimeoutMs', 'trailerStartDelayMs', 'trailerPlaybackWatchdogMs',
      'trailerVolume', 'trailerCaptions', 'touchLayoutMaxWidth', 'showLoadingScreen',
      'loadingScreenTimeoutMs', 'authWaitTimeoutMs', 'authFastPollIntervalMs',
      'authFastPollWindowMs', 'earlyStartFromStoredCredentials',
      'useBlurHashPlaceholder', 'layout', 'plateLuminance', 'plateAccentLuminance',
      'plateFallback', 'plateAccentFallback', 'plateSpecRows', 'preferLocalTrailers',
      'pauseOnHover', 'rememberOrderForSession', 'respectDataSaver',
      'measureStartup', 'enableSponsorBlock'
    ]
  };

  /* Utile si ce script est chargé avant le Media Bar ; sinon voir la section 1 */
  window.SlideshowConfig = SERVER_CONFIG;

  /* ====================================================================== */
  /* Outils communs                                                          */
  /* ====================================================================== */
  var UA = navigator.userAgent || '';
  var PLATFORM = detectPlatform(UA);
  var LOGGING = DEBUG || DEBUG_OVERLAY;
  var TICK_MS = 500;
  /* Les moteurs sans options d'écouteur (< Chrome 51) lisent cet objet comme « capture » */
  var PASSIVE_CAPTURE = { capture: true, passive: true };

  var tickTasks = [];
  var tickCount = 0;
  var tickTimer = null;
  var resyncTimer = null;
  var resyncAttempts = 0;
  var MAX_RESYNC_ATTEMPTS = 16; /* 16 * 250 ms = 4 s max, uniquement pendant fermeture OSD */
  var homeActiveCallbacks = [];
  var overlay = null;
  var overlayLines = [];

  function detectPlatform(ua) {
    if (/Web0S|webOS/i.test(ua)) return 'webos';
    if (/Tizen/i.test(ua)) return 'tizen';
    if (/\bAFT[A-Z0-9]*\b/.test(ua)) return 'firetv';
    return 'other';
  }

  function query(selector, root) {
    return (root || document).querySelector(selector);
  }

  function queryAll(selector, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(selector));
  }

  function isHomeRoute() {
    return /#!?\/home/i.test(window.location.hash);
  }

  function isVideoRoute() {
    return /#!?\/video/i.test(window.location.hash);
  }

  /* Détecte le lecteur principal sans se fier uniquement à <video>
     (la Media Bar peut créer un <video> pour un trailer local). */
  function isMainPlayerActive() {
    if (isVideoRoute()) return true;
    var osd = document.getElementById('videoOsdPage');
    if (osd && !osd.classList.contains('hide')) return true;
    return !!query('.videoPlayerContainer-onTop');
  }

  function isHomeActive() {
    return isHomeRoute() && !isMainPlayerActive();
  }

  function isPageRoot(el) {
    return !el || el === document.body || el === document.documentElement;
  }

  /* Isole les modules : une erreur dans l'un n'arrête pas les autres */
  function safely(task, arg) {
    try {
      task(arg);
    } catch (error) {
      if (window.console) window.console.error('[mediabar-tv]', error);
    }
  }

  /* Une seule minuterie pour les tâches périodiques, arrêtée hors accueil / en lecture */
  function clearResyncTimer() {
    if (resyncTimer !== null) {
      window.clearTimeout(resyncTimer);
      resyncTimer = null;
    }
  }

  function stopTickTimer() {
    if (tickTimer !== null) {
      window.clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  function onHomeActive(callback) {
    homeActiveCallbacks.push(callback);
  }

  function notifyHomeActive() {
    for (var i = 0; i < homeActiveCallbacks.length; i++) {
      safely(homeActiveCallbacks[i]);
    }
  }

  function schedulePlayerCloseResync() {
    if (resyncTimer !== null || resyncAttempts >= MAX_RESYNC_ATTEMPTS) return;
    resyncAttempts++;
    resyncTimer = window.setTimeout(function () {
      resyncTimer = null;
      syncTickTimer();
    }, 250);
  }

  function syncTickTimer() {
    if (document.hidden || !isHomeRoute()) {
      resyncAttempts = 0;
      clearResyncTimer();
      stopTickTimer();
      return;
    }
    /* Retour sur #/home alors que l'OSD/lecteur principal est encore en cours
       de fermeture : resynchronisation bornée (4 s max), sans polling permanent. */
    if (isMainPlayerActive()) {
      stopTickTimer();
      schedulePlayerCloseResync();
      return;
    }
    resyncAttempts = 0;
    clearResyncTimer();
    if (tickTasks.length && tickTimer === null) {
      tickTimer = window.setInterval(onTick, TICK_MS);
    }
    notifyHomeActive();
  }

  function every(periodMs, task) {
    tickTasks.push({ ticks: Math.max(1, Math.round(periodMs / TICK_MS)), run: task });
    syncTickTimer();
  }

  function onTick() {
    if (document.hidden || !isHomeActive()) {
      syncTickTimer();
      return;
    }
    tickCount++;
    tickTasks.forEach(function (task) {
      if (tickCount % task.ticks === 0) safely(task.run);
    });
  }

  window.addEventListener('hashchange', syncTickTimer);
  window.addEventListener('popstate', syncTickTimer);
  document.addEventListener('visibilitychange', syncTickTimer);

  function overlayLog(text) {
    if (!DEBUG_OVERLAY) return;
    overlayLines.push(text);
    if (overlayLines.length > 12) overlayLines.shift();
    if (!overlay && document.body) {
      overlay = document.createElement('div');
      overlay.style.cssText =
        'position:fixed;left:0;bottom:0;z-index:2147483647;max-width:70vw;' +
        'padding:6px 10px;background:rgba(0,0,0,0.85);color:#7CFC00;' +
        'font:16px/1.3 monospace;white-space:pre-wrap;pointer-events:none';
      document.body.appendChild(overlay);
    }
    if (overlay) overlay.textContent = overlayLines.join('\n');
  }

  function log() {
    if (!LOGGING) return;
    var text = Array.prototype.join.call(arguments, ' ');
    if (DEBUG && window.console) window.console.log('[mediabar-tv] ' + text);
    overlayLog(text);
  }

  function describe(el) {
    if (!el) return 'aucun';
    var text = el.tagName ? el.tagName.toLowerCase() : String(el);
    if (el.id) text += '#' + el.id;
    if (el.className && typeof el.className === 'string') {
      text += '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.');
    }
    if (el.getAttribute && el.getAttribute('data-index') !== null) {
      text += '[data-index=' + el.getAttribute('data-index') + ']';
    }
    return text;
  }

  function describeBox(el) {
    if (!el) return 'absent';
    var rect = el.getBoundingClientRect();
    var cs = window.getComputedStyle(el);
    return describe(el) +
      ' [x=' + Math.round(rect.left) + ' y=' + Math.round(rect.top) +
      ' w=' + Math.round(rect.width) + ' h=' + Math.round(rect.height) +
      ' display=' + cs.display + ' visibility=' + cs.visibility +
      ' opacity=' + cs.opacity + ' position=' + cs.position + ']';
  }

  /* Attend que le Media Bar soit chargé (18 s max, ralenti après 3 s) */
  function waitForMediaBar(callback) {
    var tries = 0;
    var elapsedMs = 0;
    var MAX_MS = 18000;
    (function poll() {
      var api = window.slideshowPure;
      if (api && api.STATE && api.STATE.slideshow && api.CONFIG) {
        callback(api);
      } else if (elapsedMs < MAX_MS) {
        var delay = tries < 30 ? 100 : 400;
        tries++;
        elapsedMs += delay;
        window.setTimeout(poll, delay);
      } else {
        log('window.slideshowPure introuvable après 18 s');
      }
    })();
  }

  /* ====================================================================== */
  /* Démarrage TV : rangées visibles par défaut (affichage sûr)             */
  /* ====================================================================== */
  function initTvStartupOrder() {
    if (!TV_MODE) return;

    var html = document.documentElement;
    var attempts = 0;
    var maxAttempts = 18;
    var pollTimer = null;
    var fallbackTimer = null;

    function clearTimers() {
      window.clearTimeout(pollTimer);
      window.clearTimeout(fallbackTimer);
      pollTimer = null;
      fallbackTimer = null;
    }

    function releaseFallback() {
      clearTimers();
      html.classList.remove('mb-tv-rows-pending');
      html.classList.add('mb-tv-header-ready');
      html.classList.add('mb-tv-mediabar-ready');
      log('ordre visuel TV : rangées affichées');
    }

    function check() {
      if (!isHomeActive()) {
        clearTimers();
        html.classList.remove('mb-tv-rows-pending');
        return;
      }

      if (query('.skinHeader')) html.classList.add('mb-tv-header-ready');

      var activeSlide = query('#slides-container .slide.active');
      var slideContent = activeSlide && query('.slide-content', activeSlide);
      if (html.classList.contains('mb-tv-header-ready') && activeSlide && slideContent) {
        releaseFallback();
        log('menu et Media Bar visibles ; rangées prêtes');
        return;
      }

      if (++attempts >= maxAttempts) {
        releaseFallback();
        return;
      }
      pollTimer = window.setTimeout(check, 350);
    }

    function beginHomeStartup() {
      clearTimers();
      if (!isHomeActive()) {
        html.classList.remove('mb-tv-rows-pending');
        return;
      }
      /* Affichage sûr par défaut : on ne masque temporairement les rangées que
         si la Media Bar est réellement présente. */
      var hasMediaBar = !!(window.slideshowPure || document.getElementById('slides-container'));
      if (!hasMediaBar) {
        releaseFallback();
        return;
      }
      attempts = 0;
      html.classList.remove('mb-tv-header-ready');
      html.classList.remove('mb-tv-mediabar-ready');
      html.classList.add('mb-tv-rows-pending');
      fallbackTimer = window.setTimeout(releaseFallback, 6000);
      check();
    }

    beginHomeStartup();
    window.addEventListener('hashchange', beginHomeStartup);
    window.addEventListener('popstate', beginHomeStartup);
  }
  /* ====================================================================== */
  /* 0. Jellyfin Media Player : classe client-jmp                            */
  /* ====================================================================== */
  /* Le CSS de branding (blocs 10 et 11) exclut les éléments dotés de .client-jmp.
     window.jmpInfo peut arriver tard : on revérifie pendant environ une minute. */
  function initJmpTag() {
    var JMP_UA = /JellyfinMediaPlayer|JellyfinDesktop|Jellyfin Desktop/i;
    var DELAYS = [500, 1000, 2500];
    var root = document.documentElement;
    var checks = 0;

    function tag() {
      if (root.classList.contains('client-jmp')) return;
      root.classList.add('client-jmp');
      log('Jellyfin Media Player détecté : classe client-jmp ajoutée');
    }

    (function detect() {
      if (JMP_UA.test(UA) || window.jmpInfo) {
        tag();
        /* Remet la classe si un autre script réécrit celles de <html> */
        new window.MutationObserver(tag)
          .observe(root, { attributes: true, attributeFilter: ['class'] });
      } else if (checks < 15) {
        window.setTimeout(detect, DELAYS[checks++] || 5000);
      }
    })();
  }

  /* ====================================================================== */
  /* 1. Réglages par défaut du serveur + verrouillage                        */
  /* ====================================================================== */
  /* Le plugin écrit les réglages de son tableau de bord dans CONFIG après le
     chargement, en contournant le verrou. On réapplique donc nos valeurs ; la
     barre n'est relancée que si une valeur « structurelle » a changé (3 fois max). */
  function initConfigEnforcer(api) {
    var STRUCTURAL_KEYS = [
      'layout', 'maxItems', 'maxMovies', 'maxSeries', 'maxDots', 'mixTypesInFirst',
      'preloadCount', 'plateLuminance', 'plateAccentLuminance', 'plateFallback',
      'plateAccentFallback', 'plateSpecRows', 'useBlurHashPlaceholder',
      'libraries', 'trailerLibraries'
    ];
    var keys = Object.keys(SERVER_CONFIG).filter(function (key) { return key !== 'lock'; });
    var restarts = 0;
    var pendingRestart = false;

    function differs(key) {
      var expected = SERVER_CONFIG[key];
      var actual = api.CONFIG[key];
      if (actual === expected) return false;
      /* seuls les tableaux demandent une comparaison en profondeur */
      return !Array.isArray(expected) || JSON.stringify(actual) !== JSON.stringify(expected);
    }

    function isStructural(key) {
      return STRUCTURAL_KEYS.indexOf(key) !== -1;
    }

    function runPendingRestart() {
      if (!pendingRestart || restarts >= 3) return;
      if (document.hidden || !isHomeActive()) return;
      pendingRestart = false;
      restarts++;
      log('relance différée de la barre (' + restarts + '/3)');
      api.reset();
      api.bootstrap();
    }

    function applyServerConfig(first) {
      var diff = keys.filter(differs);
      if (!first && !diff.length) return diff;

      if (first && typeof api.clearConfig === 'function') api.clearConfig();
      api.applyConfig(SERVER_CONFIG, { trusted: true, label: 'mediabar-tv' });
      if (!diff.length) {
        log('réglages déjà conformes ; verrou enregistré');
        return diff;
      }
      log('réglages appliqués :', diff.join(', '));

      var timer = api.STATE && api.STATE.slideshow && api.STATE.slideshow.slideInterval;
      if (timer && diff.indexOf('shuffleInterval') !== -1) {
        timer.interval = api.CONFIG.shuffleInterval;
      }
      return diff;
    }

    function enforce(first) {
      var diff = applyServerConfig(first);
      if (restarts < 3 && diff.some(isStructural)) {
        pendingRestart = true;
      }
      runPendingRestart();
    }

    every(3000, function () {
      if (!document.hidden && isHomeActive()) enforce(false);
    });
    onHomeActive(runPendingRestart);
    /* Enregistre immédiatement la config sans relancer le carrousel hors accueil */
    enforce(true);
  }

  /* ====================================================================== */
  /* 2. Démarrage de secours du slider                                       */
  /* ====================================================================== */
  /* Sur Silk ou le navigateur LG, le slider peut rester absent à la première
     ouverture de l'accueil. S'il manque encore 6 s après l'arrivée sur l'onglet
     Accueil, 3 essais : d'abord un hashchange, puis reset + bootstrap. */
  function initStartupWatchdog(api) {
    var homeSince = 0;
    var attempts = 0;
    var lastAttempt = 0;

    function homeTabIsActive() {
      var tab = query('.emby-tab-button-active');
      return !tab || tab.getAttribute('data-index') === '0';
    }

    function sliderShown() {
      var container = document.getElementById('slides-container');
      return !!(container && container.style.display !== 'none' &&
        query('.slide.active', container));
    }

    function describeState() {
      var container = document.getElementById('slides-container');
      var state = api.STATE.slideshow;
      return 'hash=' + window.location.hash +
        ', conteneur=' + (container ? (container.style.display || 'visible') : 'absent') +
        ', slides=' + (container ? queryAll('.slide', container).length : 0) +
        ', initialisé=' + state.hasInitialized +
        ', éléments=' + state.totalItems;
    }

    function fireHashChange() {
      var event;
      try {
        event = new window.HashChangeEvent('hashchange');
      } catch (e) {
        event = document.createEvent('Event');
        event.initEvent('hashchange', false, false);
      }
      window.dispatchEvent(event);
    }

    function retry() {
      if (attempts === 1) {
        if (/^#!?\/home(\.html)?\?/i.test(window.location.hash)) {
          window.location.hash = '#/home.html';
        }
        fireHashChange();
      } else {
        api.reset();
        api.bootstrap();
      }
    }

    every(1000, function () {
      if (document.hidden) return;
      if (!isHomeActive() || !homeTabIsActive()) {
        homeSince = 0;
        attempts = 0;
        return;
      }
      var now = Date.now();
      homeSince = homeSince || now;
      if (sliderShown()) {
        attempts = 0;
        return;
      }
      if (now - homeSince < 6000 || now - lastAttempt < 5000 || attempts >= 3) return;
      if (api.STATE.slideshow.isBootstrapping || api.STATE.slideshow.isLoading) return;

      lastAttempt = now;
      attempts++;
      if (LOGGING) log('slider absent, essai de secours ' + attempts + '/3 (' + describeState() + ')');
      retry();
    });
  }

  /* ====================================================================== */
  /* 3. Son des trailers après la première interaction                       */
  /* ====================================================================== */
  /* Les navigateurs interdisent une vidéo sonore sans interaction : le premier
     trailer joue muet, puis le son s'active au premier appui, clic ou toucher. */
  function initSound(api) {
    /* mousedown prend le relais de pointerdown avant Chrome 55 */
    var EVENTS = ['pointerdown', 'mousedown', 'keydown', 'touchstart'];

    function syncIcon() {
      if (document.hidden) return;
      var icon = query('.volume-toggle i');
      if (!icon) return;
      var wanted = api.STATE.slideshow.isMuted ? 'volume_off' : 'volume_up';
      if (icon.textContent !== wanted) icon.textContent = wanted;
    }

    function unmute(trigger) {
      var state = api.STATE.slideshow;
      state.isMuted = false;
      var player = state.players[state.itemIds[state.currentSlideIndex]];
      try {
        if (player && typeof player.unMute === 'function') {
          player.unMute();
          player.setVolume(api.CONFIG.trailerVolume);
        }
      } catch (e) { /* lecteur pas prêt */ }
      syncIcon();
      log('son activé (déclencheur : ' + trigger + ') ; lecteur courant : ' + (player ? 'oui' : 'aucun'));
    }

    function onGesture(e) {
      EVENTS.forEach(function (name) {
        window.removeEventListener(name, onGesture, PASSIVE_CAPTURE);
      });
      /* Si la première action vise l'icône de volume, on laisse la main */
      if (e.target && e.target.closest && e.target.closest('.volume-toggle')) {
        log('icône de volume utilisée : son laissé à l\'utilisateur');
        return;
      }
      unmute(e.type);
    }

    EVENTS.forEach(function (name) {
      window.addEventListener(name, onGesture, PASSIVE_CAPTURE);
    });
    every(1000, syncIcon);
    log('en attente de la première interaction pour activer le son');
  }

  /* ====================================================================== */
  /* 4. Pause de la vidéo quand la barre est hors écran ou recouverte        */
  /* ====================================================================== */
  /* Pause : barre peu visible, écran de veille, boîte de dialogue, page masquée
     ou hors accueil. Au retour, seule la vidéo du slide actif reprend, et
     seulement si c'est ce script qui l'avait mise en pause.

     v16 : la part visible vient d'un IntersectionObserver (aucune mesure de mise
     en page forcée). Le test de recouvrement (elementFromPoint) ne tourne que si
     une vidéo joue ou a été mise en pause par ce script. */
  var pauseDebugInfo = function () { return 'module de pause non initialisé'; };
  window.__mediabarPauseDebug = function () { return pauseDebugInfo(); };

  function initHiddenPause(api) {
    var SCREENSAVER_SELECTORS = '.screensaver, .backdropScreensaver, .logoScreenSaver, #screensaver';
    /* Points de test, dans le haut de la barre (hors en-tête et rangées) */
    var COVER_POINTS = [[0.3, 0.3], [0.7, 0.3], [0.5, 0.45], [0.3, 0.55], [0.7, 0.55]];
    var HAS_OBSERVER = typeof window.IntersectionObserver === 'function';
    var RATIO_STEPS = [];
    var reason = '';          /* '' = lecture autorisée */
    var coveredSince = 0;
    var lastRatio = 1;
    var lastCovered = 0;
    var paused = [];
    var observer = null;
    var observed = null;

    for (var step = 0; step <= 20; step++) RATIO_STEPS.push(step / 20);

    function screensaverActive() {
      return document.body.classList.contains('screensaver-noScroll') ||
        !!query(SCREENSAVER_SELECTORS);
    }

    /* Part visible reçue de l'IntersectionObserver */
    function onIntersect(entries) {
      var entry = entries[entries.length - 1];
      lastRatio = entry.isIntersecting ? entry.intersectionRatio : 0;
      check();
    }

    /* (Ré)observe la barre ; elle est recréée à chaque relance du Media Bar */
    function watchContainer(container) {
      if (!HAS_OBSERVER || observed === container) return;
      if (!observer) observer = new window.IntersectionObserver(onIntersect, { threshold: RATIO_STEPS });
      observer.disconnect();
      observed = container;
      observer.observe(container);
    }

    /* Repli pour les moteurs sans IntersectionObserver (mesures de mise en page) */
    function measuredRatio(container) {
      var cs = window.getComputedStyle(container);
      if (cs.display === 'none' || cs.visibility === 'hidden') return 0;
      var rect = container.getBoundingClientRect();
      if (rect.height <= 0 || rect.width <= 0) return 0;
      var viewport = window.innerHeight || document.documentElement.clientHeight;
      var visible = Math.min(rect.bottom, viewport) - Math.max(rect.top, 0);
      return Math.max(0, visible) / rect.height;
    }

    function visibleRatio(container) {
      if (!HAS_OBSERVER) return measuredRatio(container);
      watchContainer(container);
      var inline = container.style;
      if (inline.display === 'none' || inline.visibility === 'hidden') return 0;
      return lastRatio;
    }

    /* Une vidéo joue-t-elle, ou en a-t-on mis une en pause ? */
    function playbackActive() {
      if (paused.length) return true;
      var players = api.STATE.slideshow.players || {};
      var ids = Object.keys(players);
      for (var i = 0; i < ids.length; i++) {
        var player = players[ids[i]];
        if (!player || typeof player.getPlayerState !== 'function') continue;
        try {
          var state = player.getPlayerState();
          if (state === 1 || state === 3) return true;
        } catch (e) { /* lecteur pas prêt */ }
      }
      var videos = document.querySelectorAll('#slides-container video');
      for (var j = 0; j < videos.length; j++) {
        if (!videos[j].paused && !videos[j].ended) return true;
      }
      return false;
    }

    /* Nombre de points (sur 5) recouverts par un élément étranger à la barre */
    function coveredPoints(container) {
      var rect = container.getBoundingClientRect();
      var x0 = Math.max(rect.left, 0);
      var x1 = Math.min(rect.right, window.innerWidth || document.documentElement.clientWidth);
      var y0 = Math.max(rect.top, 0);
      var y1 = Math.min(rect.bottom, window.innerHeight || document.documentElement.clientHeight);
      if (x1 <= x0 || y1 <= y0) return 0;
      return COVER_POINTS.filter(function (point) {
        var el = document.elementFromPoint(x0 + (x1 - x0) * point[0], y0 + (y1 - y0) * point[1]);
        return !isPageRoot(el) && !container.contains(el);
      }).length;
    }

    /* Raison de la suspension, les tests les moins coûteux en premier */
    function computeReason() {
      if (document.hidden) return 'page masquée';
      if (!isHomeActive()) return 'hors accueil';
      if (screensaverActive()) return 'écran de veille';

      var container = document.getElementById('slides-container');
      if (!container) return 'barre absente';

      lastRatio = visibleRatio(container);
      if (lastRatio < (reason === 'hors écran' ? RESUME_VISIBLE_RATIO : PAUSE_VISIBLE_RATIO)) {
        return 'hors écran';
      }

      /* Rien ne joue : inutile de tester le recouvrement (mesure coûteuse) */
      if (!reason && !playbackActive()) {
        coveredSince = 0;
        lastCovered = 0;
        return '';
      }

      lastCovered = coveredPoints(container);
      if (lastCovered < 3) {
        coveredSince = 0;
        return '';
      }
      if (reason === 'recouvert') return reason;
      /* 300 ms de recouvrement continu : évite les faux positifs des transitions */
      coveredSince = coveredSince || Date.now();
      return Date.now() - coveredSince >= 300 ? 'recouvert' : '';
    }

    function remember(kind, target) {
      var known = paused.some(function (entry) { return entry.target === target; });
      if (!known) paused.push({ kind: kind, target: target });
    }

    function pausePlayers() {
      var players = api.STATE.slideshow.players || {};
      Object.keys(players).forEach(function (id) {
        var player = players[id];
        if (!player || typeof player.pauseVideo !== 'function' ||
            typeof player.getPlayerState !== 'function') return;
        try {
          var state = player.getPlayerState();
          if (state === 1 || state === 3) { /* lecture ou mise en tampon */
            player.pauseVideo();
            remember('yt', player);
          }
        } catch (e) { /* lecteur pas prêt */ }
      });
      queryAll('#slides-container video').forEach(function (video) {
        if (video.paused || video.ended) return;
        video.pause();
        remember('video', video);
      });
    }

    function resume(entry, currentPlayer) {
      var target = entry.target;
      if (entry.kind === 'yt') {
        if (target === currentPlayer && typeof target.playVideo === 'function') target.playVideo();
        return;
      }
      var slide = target.closest('.slide');
      if (!slide || !slide.classList.contains('active') || !document.body.contains(target)) return;
      var promise = target.play();
      if (promise && promise.catch) promise.catch(function () { /* lecture refusée */ });
    }

    function resumePlayers() {
      var state = api.STATE.slideshow;
      var current = state.players && state.itemIds ?
        state.players[state.itemIds[state.currentSlideIndex]] : null;
      var list = paused;
      paused = [];
      list.forEach(function (entry) {
        try {
          resume(entry, current);
        } catch (e) { /* lecteur détruit entre-temps */ }
      });
    }

    function check() {
      var next = computeReason();
      if (next) {
        if (next !== reason) log('trailers en pause :', next);
        reason = next;
        pausePlayers(); /* remet aussi en pause une vidéo relancée par le plugin */
      } else if (reason) {
        reason = '';
        coveredSince = 0;
        log('reprise des trailers');
        resumePlayers();
      }
    }

    pauseDebugInfo = function () {
      var text = 'suspendu=' + !!reason + ' raison=' + (reason || 'aucune') +
        ' partVisible=' + Math.round(lastRatio * 100) + '%' +
        ' pointsRecouverts=' + lastCovered + '/5' +
        ' écranDeVeille=' + screensaverActive() +
        ' vidéosEnPause=' + paused.length +
        ' observateur=' + HAS_OBSERVER;
      if (window.console) window.console.log('[mediabar-tv] ' + text);
      return text;
    };

    every(COVER_CHECK_MS, check);
    /* Réactions immédiates : navigation, page masquée, écran de veille ;
       le défilement est couvert par l'IntersectionObserver */
    window.addEventListener('hashchange', check);
    document.addEventListener('visibilitychange', check);
    new window.MutationObserver(check)
      .observe(document.body, { attributes: true, attributeFilter: ['class'] });
    /* Repli sans IntersectionObserver : on garde l'écoute du défilement */
    if (!HAS_OBSERVER) {
      var scrollTimer = 0;
      window.addEventListener('scroll', function () {
        if (scrollTimer) return;
        scrollTimer = window.setTimeout(function () {
          scrollTimer = 0;
          check();
        }, 100);
      }, PASSIVE_CAPTURE);
    }

    log('pause des trailers hors écran activée');
  }

  /* ====================================================================== */
  /* 5. Télécommande TV (webOS, Tizen, Fire TV)                              */
  /* ====================================================================== */
  function initTvRemote() {
    var KEY = { ENTER: 13, LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40 };
    /* Retour : webOS 461, Tizen 10009, Android/Fire TV 4, Échap 27 */
    var BACK_KEYS = [461, 10009, 4, 27];
    var GUARD_MS = 30000;
    var BUTTON_SELECTOR = '.play-button, .detail-button, .favorite-button';
    var ROW_SELECTOR = 'button, a[href], [tabindex], .itemAction';
    var HOME_TAB_SELECTORS = [
      '.emby-tab-button[data-index="0"]',
      '.headerTabs .emby-tab-button',
      '.emby-tabs-slider .emby-tab-button',
      '.emby-tab-button-active',
      '.emby-tab-button'
    ];

    var userMoved = false;
    var guardUntil = 0;
    var guardLogs = 0;
    var focusFailLogs = 0;
    var shielded = false;
    var shieldTimer = 0;
    var slideTimer = 0;
    var focusPollTimer = null;
    var focusDone = false;
    /* Position du dernier élément focalisé dans les rangées */
    var lastRow = null;
    var supportsPreventScroll = detectPreventScroll();

    /* ---------- Styles et bouclier de démarrage ---------- */

    function detectPreventScroll() {
      var supported = false;
      try {
        document.createElement('div').focus({
          get preventScroll() {
            supported = true;
            return false;
          }
        });
      } catch (e) { /* non pris en charge */ }
      return supported;
    }

    function injectStyles() {
      var css = [
        '#slides-container .play-button:focus,' +
        '#slides-container .detail-button:focus,' +
        '#slides-container .favorite-button:focus{' +
        'outline:none!important;' +
        'box-shadow:0 0 0 .3rem #fff,0 0 0 .6rem rgba(0,0,0,.6)!important}'
      ];
      if (CUSTOM_TAB_FOCUS) {
        css.push(
          '.emby-tab-button:focus,.headerHomeButton:focus,' +
          '.skinHeader .emby-tab-button:focus,.skinHeader .headerHomeButton:focus{' +
          'outline:none!important;background-color:rgba(255,255,255,.22)!important}'
        );
      }
      if (STARTUP_FOCUS_SHIELD) {
        var rows = '.mb-startup .homeSectionsContainer ';
        var noZoom = '{-webkit-transform:none!important;transform:none!important}';
        css.push(
          rows + ':focus{outline:none!important;box-shadow:none!important}',
          rows + '.card:focus>.cardBox' + noZoom,
          /* Règle à part : un moteur sans :focus-within rejette toute la règle */
          rows + '.card:focus-within>.cardBox' + noZoom,
          rows + '.card .cardBox,' + rows + '.card .cardScalable{border-color:transparent!important}'
        );
      }
      var style = document.createElement('style');
      style.textContent = css.join('\n');
      (document.head || document.documentElement).appendChild(style);
    }

    function liftShield() {
      if (!shielded) return;
      shielded = false;
      window.clearTimeout(shieldTimer);
      document.documentElement.classList.remove('mb-startup');
      log('bouclier de démarrage levé');
    }

    /* (Ré)arme la fenêtre de garde de 30 s */
    function armGuard() {
      guardUntil = Date.now() + GUARD_MS;
      if (!shielded) return;
      window.clearTimeout(shieldTimer);
      shieldTimer = window.setTimeout(liftShield, GUARD_MS);
    }

    var MOVE_EVENTS = ['pointerdown', 'mousedown', 'touchstart'];

    function detachMoveListeners() {
      MOVE_EVENTS.forEach(function (name) {
        window.removeEventListener(name, markUserMoved, PASSIVE_CAPTURE);
      });
    }

    function stopFocusPoll() {
      if (focusPollTimer !== null) {
        window.clearTimeout(focusPollTimer);
        focusPollTimer = null;
      }
    }

    function markUserMoved() {
      if (userMoved) return;
      userMoved = true;
      stopFocusPoll();
      detachMoveListeners();
      liftShield();
    }

    function guardActive() {
      return !userMoved && Date.now() <= guardUntil;
    }

    /* ---------- Carrousel ---------- */

    function isArrow(key) {
      return key >= KEY.LEFT && key <= KEY.DOWN;
    }

    function activeSlide() {
      return query('#slides-container .slide.active');
    }

    function activeButtons() {
      var slide = activeSlide();
      return slide ? queryAll(BUTTON_SELECTOR, slide) : [];
    }

    /* Le bouton Lecture en priorité (l'ordre change selon le layout) */
    function preferredButton(list) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].classList.contains('play-button')) return list[i];
      }
      return list[0];
    }

    /* Bouton le plus proche dans la direction de la flèche, selon l'écran */
    function neighborInDirection(el, list, key) {
      var horizontal = key === KEY.LEFT || key === KEY.RIGHT;
      var sign = key === KEY.RIGHT || key === KEY.DOWN ? 1 : -1;
      var from = el.getBoundingClientRect();
      var best = null;
      var bestScore = Infinity;

      list.forEach(function (other) {
        if (other === el) return;
        var to = other.getBoundingClientRect();
        if (to.width <= 0 || to.height <= 0) return;
        var dx = (to.left + to.width / 2) - (from.left + from.width / 2);
        var dy = (to.top + to.height / 2) - (from.top + from.height / 2);
        var height = Math.max(from.height, to.height);
        var primary = sign * (horizontal ? dx : dy);
        var secondary = Math.abs(horizontal ? dy : dx);
        var minStep = horizontal ? 2 : height * 0.5;
        var maxDrift = 0.6 * (horizontal ? height : Math.max(from.width, to.width));
        if (primary <= minStep || secondary > maxDrift) return;

        var score = primary + secondary * 2;
        if (score < bestScore) {
          bestScore = score;
          best = other;
        }
      });
      return best;
    }

    function neighbor(el, list, key) {
      if (SPATIAL_CAROUSEL_NAV) return neighborInDirection(el, list, key);
      var i = list.indexOf(el);
      if (key === KEY.RIGHT) return list[i + 1] || null;
      if (key === KEY.LEFT) return list[i - 1] || null;
      return null;
    }

    function setTabindex(el, value) {
      if (el.getAttribute('tabindex') !== value) el.setAttribute('tabindex', value);
    }

    /* Seuls les boutons de la slide visible sont atteignables */
    function syncTabindex() {
      queryAll('#slides-container .slide').forEach(function (slide) {
        var wanted = slide.classList.contains('active') ? '0' : '-1';
        queryAll('button', slide).forEach(function (button) { setTabindex(button, wanted); });
      });
      queryAll('#slides-container iframe').forEach(function (frame) { setTabindex(frame, '-1'); });
    }

    /* ---------- Focus ---------- */

    function resetScroll() {
      [document.getElementById('slides-container'), query('.homeSectionsContainer')]
        .forEach(function (start) {
          for (var node = start; node; node = node.parentElement) {
            if (node.scrollTop) node.scrollTop = 0;
          }
        });
      window.scrollTo(0, 0);
      if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
    }

    function focusElement(el, allowScroll) {
      el.focus({ preventScroll: !allowScroll });
      /* Avant Chrome 64, preventScroll est ignoré : on remet le haut de page */
      if (!allowScroll && !supportsPreventScroll) resetScroll();
    }

    function focusFromTop(el) {
      resetScroll();
      focusElement(el, false);
      return document.activeElement === el;
    }

    function hasSize(el) {
      return el.offsetWidth > 0 && el.offsetHeight > 0;
    }

    function isShown(el) {
      if (!hasSize(el)) return false;
      var cs = window.getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') return false;
      var rect = el.getBoundingClientRect();
      var width = window.innerWidth || document.documentElement.clientWidth;
      var height = window.innerHeight || document.documentElement.clientHeight;
      return rect.right > 0 && rect.bottom > 0 && rect.left < width && rect.top < height;
    }

    function findFirst(selectors, test) {
      for (var s = 0; s < selectors.length; s++) {
        var found = document.querySelectorAll(selectors[s]);
        for (var i = 0; i < found.length; i++) {
          if (test(found[i])) return found[i];
        }
      }
      return null;
    }

    /* D'abord un élément réellement visible, sinon un élément dimensionné */
    function firstVisible(selectors) {
      return findFirst(selectors, isShown) || findFirst(selectors, hasSize);
    }

    function homeTab() {
      return firstVisible(HOME_TAB_SELECTORS);
    }

    function homeButton() {
      return firstVisible(['.headerHomeButton']);
    }

    function focusHome() {
      var tab = homeTab();
      if (!tab) {
        if (focusFailLogs++ < 5) log('focusHome : onglet Accueil introuvable ou invisible');
        return false;
      }
      var ok = focusFromTop(tab);
      if (!ok && LOGGING && focusFailLogs++ < 5) {
        log('focusHome : focus refusé sur', describeBox(tab), '; actif :', describe(document.activeElement));
      }
      return ok;
    }

    function focusHomeButton() {
      var button = homeButton();
      return !!button && focusFromTop(button);
    }

    function focusCarousel() {
      var list = activeButtons();
      if (!list.length) return false;
      syncTabindex();
      focusFromTop(preferredButton(list));
      return true;
    }

    function focusDefault() {
      if (DEFAULT_FOCUS === 'home') return focusHome() || focusCarousel();
      if (DEFAULT_FOCUS === 'homebutton') return focusHomeButton() || focusHome() || focusCarousel();
      if (DEFAULT_FOCUS === 'carousel') return focusCarousel() || focusHome();
      return false;
    }

    /* ---------- Rangées de médias ---------- */

    function isInRows(el) {
      var rows = query('.homeSectionsContainer');
      return !!rows && rows.contains(el);
    }

    /* Parcourt les éléments focusables visibles des rangées et s'arrête dès que
       visit() renvoie true, pour ne pas mesurer des centaines de cartes */
    function someRowItem(visit) {
      var rows = query('.homeSectionsContainer');
      if (!rows) return false;
      var nodes = rows.querySelectorAll(ROW_SELECTOR);
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (el.disabled || el.tabIndex < 0) continue;
        var rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && visit(el, rect)) return true;
      }
      return false;
    }

    /* Élément le plus haut, puis le plus à gauche */
    function firstRowTarget() {
      var best = null;
      var bestRect = null;
      someRowItem(function (el, rect) {
        if (!best || rect.top < bestRect.top ||
            (rect.top === bestRect.top && rect.left < bestRect.left)) {
          best = el;
          bestRect = rect;
        }
      });
      return best;
    }

    function isInTopRow(el) {
      var limit = el.getBoundingClientRect().top + 4;
      return !someRowItem(function (other, rect) {
        return other !== el && rect.bottom <= limit;
      });
    }

    function pageScrollY() {
      return window.pageYOffset ||
        (document.scrollingElement ? document.scrollingElement.scrollTop : 0) || 0;
    }

    /* Reprend le focus près d'un élément disparu (bouton « Discover More ») */
    function focusNearLastRow() {
      var scrollY = pageScrollY();
      var best = null;
      var bestDistance = Infinity;
      someRowItem(function (el, rect) {
        var distance = Math.abs(rect.top + scrollY - lastRow.top) +
          Math.abs(rect.left - lastRow.left) * 0.25;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = el;
        }
      });
      if (!best) return false;
      focusElement(best, true);
      return document.activeElement === best;
    }

    /* Mémorise la position dans les rangées ; au démarrage, reprend aussitôt le
       focus que Jellyfin place de lui-même sur un média */
    function onFocusIn(e) {
      if (!isHomeActive()) return;
      var target = e.target;
      if (!isInRows(target)) {
        lastRow = null;
        return;
      }
      var rect = target.getBoundingClientRect();
      lastRow = { top: rect.top + pageScrollY(), left: rect.left };
      if (!guardActive()) return;

      if (LOGGING && guardLogs++ < 6) log('garde : Jellyfin a mis le focus sur', describe(target), '→ on le reprend');
      focusDefault();
      resetScroll();
      window.setTimeout(function () {
        if (!userMoved) resetScroll();
      }, 0);
    }

    /* Reprend le focus s'il retombe sur <body> (en-tête recréé par Jellyfin) */
    function startFocusKeeper() {
      if (!KEEP_INITIAL_FOCUS) return;
      var restores = 0;
      var timer = window.setInterval(function () {
        if (!guardActive() || !isHomeActive() || restores >= 10) {
          window.clearInterval(timer);
          return;
        }
        if (document.hidden || !isPageRoot(document.activeElement)) return;
        restores++;
        log('focus retombé sur <body> : reprise (' + restores + '/10)');
        focusDefault();
      }, 500);
    }

    function logFocusLater(delay) {
      window.setTimeout(function () {
        log('focus après ' + delay + ' ms :', describe(document.activeElement));
      }, delay);
    }

    function initialFocus() {
      if (DEFAULT_FOCUS === 'none' || userMoved || focusDone) return;
      var tries = 0;

      function poll() {
        focusPollTimer = null;
        if (userMoved || focusDone) return;
        if (document.hidden || !isHomeActive()) {
          /* Suspendu hors accueil / pendant la lecture ; repris via onHomeActive */
          return;
        }
        if (focusDefault()) {
          focusDone = true;
          armGuard();
          startFocusKeeper();
          if (LOGGING) {
            log('focus initial placé (' + DEFAULT_FOCUS + ') sur :', describe(document.activeElement));
            [500, 1500, 3000, 6000].forEach(logFocusLater);
          }
          return;
        }
        if (LOGGING && tries % 20 === 0) {
          log('attente (essai ' + tries + ') : accueil=' + isHomeActive() +
            ', onglet=' + (homeTab() ? 'trouvé' : 'introuvable') +
            ', carrousel=' + (activeButtons().length ? 'prêt' : 'absent'));
        }
        if (++tries < 160) {
          /* 100 ms pendant 5 s, puis 250 ms (environ 30 s au total) */
          focusPollTimer = window.setTimeout(poll, tries < 50 ? 100 : 250);
        } else {
          log('focus initial abandonné');
          debugDump();
        }
      }

      function resume() {
        if (userMoved || focusDone || document.hidden || !isHomeActive()) return;
        if (focusPollTimer !== null) return;
        tries = 0;
        poll();
      }

      onHomeActive(resume);
      resume();
    }

    /* ---------- Touches ---------- */

    function stop(e) {
      e.preventDefault();
      e.stopPropagation();
    }

    /* Bloque l'action native et place le focus */
    function moveTo(e, el, allowScroll) {
      stop(e);
      focusElement(el, allowScroll);
    }

    /* Change de slide puis focalise le bouton Lecture de la nouvelle */
    function goToSlide(direction) {
      var api = window.slideshowPure;
      if (!api) return;
      var before = activeSlide();
      var beforeId = before && before.getAttribute('data-item-id');
      var tries = 0;

      window.clearTimeout(slideTimer);
      if (direction > 0) api.nextSlide();
      else api.prevSlide();

      (function waitForNewSlide() {
        var now = activeSlide();
        if (now && now.getAttribute('data-item-id') !== beforeId) {
          syncTabindex();
          var list = activeButtons();
          if (list.length) focusElement(preferredButton(list), false);
        } else if (++tries < 30) {
          slideTimer = window.setTimeout(waitForNewSlide, 100);
        }
      })();
    }

    function closePanel() {
      var api = window.slideshowPure;
      if (api && api.settings && typeof api.settings.close === 'function') api.settings.close();
      if (!focusCarousel()) focusDefault();
    }

    function onPanelKey(e, key, el, panel) {
      if (BACK_KEYS.indexOf(key) !== -1) {
        stop(e);
        closePanel();
        return;
      }
      if (key === KEY.ENTER) return; /* comportement natif */
      if (el.type === 'range' && (key === KEY.LEFT || key === KEY.RIGHT)) return;

      var usable = queryAll('button, input', panel).filter(function (node) {
        return !node.disabled && node.offsetParent !== null;
      });
      stop(e);
      if (!usable.length) { /* tout est verrouillé */
        closePanel();
        return;
      }
      var step = key === KEY.UP || key === KEY.LEFT ? -1 : 1;
      var next = usable[usable.indexOf(el) + step];
      if (next) focusElement(next, false);
    }

    /* Flèche alors que rien n'a le focus : éviter que Jellyfin choisisse seul */
    function onLostFocusKey(e) {
      if (lastRow && focusNearLastRow()) {
        stop(e);
        log('focus perdu dans les rangées : repris sur', describe(document.activeElement));
      } else if (DEFAULT_FOCUS !== 'none') {
        stop(e);
        focusDefault();
      }
    }

    function onCarouselKey(e, key, el) {
      var list = activeButtons();

      if (list.indexOf(el) === -1) {
        /* Engrenage, pause, volume, slide disparue : retour aux boutons */
        if (isArrow(key) && list.length) {
          stop(e);
          focusCarousel();
        }
        return;
      }
      if (key === KEY.ENTER) {
        stop(e);
        el.click();
        return;
      }
      if (!isArrow(key)) return;

      var next = neighbor(el, list, key);
      if (next) {
        moveTo(e, next, false);
      } else if (key === KEY.LEFT || key === KEY.RIGHT) {
        stop(e);
        goToSlide(key === KEY.RIGHT ? 1 : -1);
      } else if (key === KEY.DOWN) {
        var card = firstRowTarget();
        if (card) moveTo(e, card, true);
      } else {
        var tab = homeTab();
        if (tab) moveTo(e, tab, false);
      }
    }

    /* Bas depuis un onglet, ou Haut depuis la première rangée : vers le carrousel */
    function onOutsideKey(e, key, el) {
      var fromTab = key === KEY.DOWN && el.classList.contains('emby-tab-button');
      var fromRows = key === KEY.UP && isInRows(el);
      if (!(fromTab || fromRows) || !activeButtons().length) return;
      if (fromRows && !isInTopRow(el)) return;
      stop(e);
      focusCarousel();
    }

    function onKeyDown(e) {
      var key = e.keyCode;
      var isBack = BACK_KEYS.indexOf(key) !== -1;
      if (!isBack && !isArrow(key) && key !== KEY.ENTER) return;
      if (!isHomeActive()) return;
      var panel = query('.ss-settings.is-open');
      if (isBack && !panel) return;
      markUserMoved();

      var el = document.activeElement;
      if (panel && el && panel.contains(el)) {
        onPanelKey(e, key, el, panel);
      } else if (isArrow(key) && isPageRoot(el)) {
        onLostFocusKey(e);
      } else if (el) {
        var stage = document.getElementById('slides-container');
        if (stage && stage.contains(el)) onCarouselKey(e, key, el);
        else onOutsideKey(e, key, el);
      }
    }

    /* ---------- Diagnostic ---------- */

    function debugDump() {
      var buttons = activeButtons().map(function (button) {
        var rect = button.getBoundingClientRect();
        return describe(button) + '@x=' + Math.round(rect.left) + ',y=' + Math.round(rect.top);
      });
      var text = [
        'largeur=' + window.innerWidth + ' hauteur=' + window.innerHeight +
          ' ratio=' + (window.devicePixelRatio || 1),
        'html.class=' + document.documentElement.className,
        'hash=' + window.location.hash + ' accueil=' + isHomeRoute() + ' actif=' + isHomeActive(),
        'affichage TV=' + TV_MODE + ' trailers=' + SERVER_CONFIG.enableTrailers,
        'skinHeader : ' + describeBox(query('.skinHeader')),
        'headerTabs : ' + describeBox(query('.headerTabs')),
        'onglet Accueil : ' + describeBox(homeTab()),
        'icône maison : ' + describeBox(homeButton()),
        'focus actuel : ' + describe(document.activeElement),
        'boutons carrousel (ordre HTML) : ' + (buttons.length ? buttons.join(' | ') : 'aucun'),
        'navigation spatiale : ' + SPATIAL_CAROUSEL_NAV,
        'pause des trailers : ' + pauseDebugInfo()
      ].join('\n');
      overlayLog('--- diagnostic ---\n' + text);
      if (window.console) window.console.log('[mediabar-tv] diagnostic\n' + text);
      return text;
    }

    /* ---------- Mise en place ---------- */

    injectStyles();
    if (STARTUP_FOCUS_SHIELD && DEFAULT_FOCUS !== 'none') {
      shielded = true;
      document.documentElement.classList.add('mb-startup');
    }
    /* Armée dès maintenant : Jellyfin peut focaliser un média très tôt */
    armGuard();

    window.__mediabarTvDebug = debugDump;
    document.addEventListener('focusin', onFocusIn, true);
    window.addEventListener('keydown', onKeyDown, true);
    /* Souris, Magic Remote, toucher : l'utilisateur reprend la main */
    MOVE_EVENTS.forEach(function (name) {
      window.addEventListener(name, markUserMoved, PASSIVE_CAPTURE);
    });
    every(500, function () {
      if (!document.hidden && isHomeActive()) syncTabindex();
    });

    /* Injecté tard (JavaScript Injector) : la page est souvent déjà chargée */
    initialFocus();
  }

  /* ====================================================================== */
  /* 6. Clic à la souris en affichage TV                                     */
  /* ====================================================================== */
  /* En affichage TV, Jellyfin centre à l'écran l'élément qui reçoit le focus : au
     clic, le bouton se déplace avant le relâchement et le clic est perdu. On
     empêche donc la souris de donner le focus (le clavier n'est pas concerné). */
  function keepClickInPlace(e) {
    if (!isHomeActive()) return;
    var button = e.target.closest && e.target.closest('#slides-container button');
    if (button && (button.closest('.layout-tv') || button.closest('.budflix-tv'))) {
      e.preventDefault();
    }
  }

  /* ====================================================================== */
  /* Démarrage                                                               */
  /* ====================================================================== */
  initTvStartupOrder();
  var tvRemoteActive = TV_REMOTE_SUPPORT && (PLATFORM !== 'other' || FORCE_TV_REMOTE);
  var trailersOn = !!SERVER_CONFIG.enableTrailers;
  log('v18 chargée ; plateforme :', PLATFORM, '; affichage TV :', TV_MODE,
    '; trailers :', trailersOn, '; télécommande :', tvRemoteActive);

  /* Jellyfin Media Player n'existe que sur ordinateur */
  if (TAG_JMP_CLIENT && PLATFORM === 'other') safely(initJmpTag);

  waitForMediaBar(function (api) {
    log('Media Bar détecté');
    safely(initConfigEnforcer, api);
    if (STARTUP_WATCHDOG) safely(initStartupWatchdog, api);
    /* Sans trailers (affichage TV par défaut), son et pause n'ont rien à gérer */
    if (trailersOn && SOUND_ON_BY_DEFAULT) safely(initSound, api);
    if (trailersOn && PAUSE_TRAILERS_WHEN_HIDDEN) safely(initHiddenPause, api);
  });

  if (tvRemoteActive) {
    if (TV_MODE && window.requestAnimationFrame) {
      /* Laisse d'abord le navigateur peindre le menu et la Media Bar. */
      window.requestAnimationFrame(function () {
        window.requestAnimationFrame(function () { safely(initTvRemote); });
      });
    } else {
      safely(initTvRemote);
    }
  }

  /* Hors télécommande aussi : l'affichage TV peut être choisi sur ordinateur */
  document.addEventListener('mousedown', keepClickInPlace, true);
})(window, document);
