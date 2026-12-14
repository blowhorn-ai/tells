import { scoreBehavior, summarizePointerMoves } from "../../../public/behavior-score.js";

// Evidence the Worker can re-derive. The known-good sessions are active enough to clear 0.5;
// the automation control is an idle page, which derives to 0.03.
function behaviorFromEvents(recentEvents, { elapsedMs, rafStdDev }) {
  const eventCounts = {};
  for (const event of recentEvents) eventCounts[event.type] = (eventCounts[event.type] || 0) + 1;
  const pointer = summarizePointerMoves(recentEvents);
  const summary = {
    elapsedMs,
    eventCounts,
    pointerMoveSamples: pointer.pointerMoveSamples,
    pointerDistance: pointer.pointerDistance,
    pointerSpeedStdDev: pointer.pointerSpeedStdDev,
    rafStdDev
  };
  return {
    score: scoreBehavior({ ...summary, interactionCompleted: false }),
    summary,
    recentEvents
  };
}

const activeBehavior = behaviorFromEvents([
  { type: "pointermove", t: 100, x: 0, y: 0 },
  { type: "pointermove", t: 180, x: 40, y: 10 },
  { type: "pointermove", t: 260, x: 90, y: 30 },
  { type: "pointermove", t: 360, x: 150, y: 40 },
  { type: "pointermove", t: 480, x: 220, y: 80 },
  { type: "pointerdown", t: 520, x: 220, y: 80 },
  { type: "click", t: 560, x: 220, y: 80 },
  { type: "keydown", t: 620 },
  { type: "scroll", t: 740, x: 0, y: 40 }
], { elapsedMs: 5600, rafStdDev: 1.5 });

const idleBehavior = behaviorFromEvents([], { elapsedMs: 5000, rafStdDev: 0 });

export const knownGoodBrowserReports = [
  buildBrowserReport({
    name: "Chrome on macOS",
    headers: {
      "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      "accept-language": "en-GB,en;q=0.9",
      "sec-ch-ua": '"Chromium";v="126", "Google Chrome";v="126", "Not-A.Brand";v="99"',
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"macOS"',
      "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    },
    browser: {
      platform: "MacIntel",
      vendor: "Google Inc.",
      language: "en-GB",
      languages: ["en-GB", "en"],
      hardwareConcurrency: 10,
      deviceMemory: 8,
      plugins: chromePlugins(),
      screen: desktopScreen(1440, 900),
      userAgentData: {
        brands: [{ brand: "Chromium", version: "126" }, { brand: "Google Chrome", version: "126" }, { brand: "Not-A.Brand", version: "99" }],
        mobile: false,
        platform: "macOS"
      },
      // A maximized window on a 1470 x 956 MacBook screen, no flags, no side panel and DevTools closed, as measured on Chrome 158.
      windowGeometry: [{ t: 0, outerWidth: 1470, outerHeight: 838, innerWidth: 1470, innerHeight: 751, devicePixelRatio: 2 }],
      takeoverOverlay: { scanned: true, candidates: [] },
      sideChrome: null
    },
    worker: {
      platform: "MacIntel",
      language: "en-GB",
      hardwareConcurrency: 10,
      deviceMemory: 8
    }
  }),
  buildBrowserReport({
    name: "Edge on Windows",
    headers: {
      "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      "accept-language": "en-US,en;q=0.9",
      "sec-ch-ua": '"Chromium";v="126", "Microsoft Edge";v="126", "Not-A.Brand";v="99"',
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"Windows"',
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0"
    },
    browser: {
      platform: "Win32",
      vendor: "Google Inc.",
      language: "en-US",
      languages: ["en-US", "en"],
      hardwareConcurrency: 12,
      deviceMemory: 16,
      plugins: chromePlugins(),
      screen: desktopScreen(1920, 1080)
    },
    worker: {
      platform: "Win32",
      language: "en-US",
      hardwareConcurrency: 12,
      deviceMemory: 16
    }
  }),
  buildBrowserReport({
    name: "Firefox on Linux",
    headers: {
      "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      "accept-language": "en-GB,en;q=0.7",
      "user-agent": "Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0"
    },
    browser: {
      platform: "Linux x86_64",
      vendor: "",
      language: "en-GB",
      languages: ["en-GB", "en"],
      hardwareConcurrency: 8,
      deviceMemory: null,
      plugins: [],
      screen: desktopScreen(1366, 768)
    },
    worker: {
      platform: "Linux x86_64",
      language: "en-GB",
      hardwareConcurrency: 8,
      deviceMemory: null
    }
  }),
  buildBrowserReport({
    name: "Safari on iPhone",
    headers: {
      "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "accept-language": "en-GB,en;q=0.9",
      "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"
    },
    browser: {
      platform: "iPhone",
      vendor: "Apple Computer, Inc.",
      language: "en-GB",
      languages: ["en-GB", "en"],
      hardwareConcurrency: 6,
      deviceMemory: null,
      maxTouchPoints: 5,
      plugins: [],
      screen: mobileScreen(390, 844)
    },
    worker: {
      platform: "iPhone",
      language: "en-GB",
      hardwareConcurrency: 6,
      deviceMemory: null
    }
  }),
  buildBrowserReport({
    name: "Chrome on Android",
    headers: {
      "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      "accept-language": "en-GB,en;q=0.9",
      "sec-ch-ua": '"Chromium";v="126", "Google Chrome";v="126", "Not-A.Brand";v="99"',
      "sec-ch-ua-mobile": "?1",
      "sec-ch-ua-platform": '"Android"',
      "user-agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
    },
    browser: {
      platform: "Linux armv8l",
      vendor: "Google Inc.",
      language: "en-GB",
      languages: ["en-GB", "en"],
      hardwareConcurrency: 8,
      deviceMemory: 8,
      maxTouchPoints: 5,
      plugins: [],
      screen: mobileScreen(412, 915)
    },
    worker: {
      platform: "Linux armv8l",
      language: "en-GB",
      hardwareConcurrency: 8,
      deviceMemory: 8
    }
  })
];

export const disallowedKnownGoodReasonIds = [
  "automation_globals",
  "automation_user_agent",
  "client_headless_user_agent",
  "empty_plugins_chromium",
  "managed_bot_score_low",
  "navigator_webdriver",
  "prototype_getter_not_native",
  "screen_viewport_impossible",
  "ua_platform_mismatch",
  "worker_platform_mismatch",
  "webdriver_own_property",
  "webdriver_getter_patched",
  "native_function_patched",
  "prototype_lie_mismatch",
  "document_automation_keys",
  "synthetic_input",
  "input_while_hidden",
  "input_without_focus",
  "notification_permission_contradiction",
  "zero_size_window",
  "infobar_band",
  "infobar_appeared",
  "takeover_overlay"
];

export const automationControlReport = {
  headers: {
    "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "accept-language": "en-GB,en;q=0.9",
    "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/126.0.0.0 Safari/537.36"
  },
  client: {
    ...knownGoodBrowserReports[0].client,
    browser: {
      ...knownGoodBrowserReports[0].client.browser,
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/126.0.0.0 Safari/537.36",
      platform: "Linux x86_64",
      webdriver: true
    },
    automation: {
      present: ["__webdriver_script_fn"],
      webdriver: true,
      cdpSerializationSignal: true
    },
    tells: {
      webdriver: { definedOn: "navigator", getterNative: false },
      nativeFunctions: { functionToString: true, permissionsQuery: false },
      documentAutomationKeys: ["$cdc_asdjflasutopfhvcZLmcfl_"],
      chromeMajor: 126,
      input: { count: 4, untrusted: 2, trustedWhileHidden: 2, trustedWithoutFocus: 2 }
    },
    // A main-thread-only canvas spoof: steady on the page, different in the worker and iframe.
    fingerprints: {
      ...knownGoodBrowserReports[0].client.fingerprints,
      stability: {
        canvas: { reads: 3, distinct: 1, workerMatch: false, iframeMatch: false, controlAltered: true, classification: "stable" }
      }
    },
    behavior: idleBehavior
  }
};

function buildBrowserReport({ name, headers, browser, worker }) {
  const workerProfile = {
    userAgent: headers["user-agent"],
    platform: worker.platform,
    language: worker.language,
    languages: browser.languages,
    hardwareConcurrency: worker.hardwareConcurrency,
    deviceMemory: worker.deviceMemory,
    webdriver: false
  };

  return {
    name,
    headers,
    client: {
      page: {
        url: "http://127.0.0.1:8788/",
        origin: "http://127.0.0.1:8788",
        referrer: null,
        title: "Am I a Bot?",
        visibilityState: "visible",
        isSecureContext: true,
        crossOriginIsolated: false,
        elapsedMs: 5600
      },
      browser: {
        userAgent: headers["user-agent"],
        platform: browser.platform,
        vendor: browser.vendor,
        language: browser.language,
        languages: browser.languages,
        webdriver: false,
        hardwareConcurrency: browser.hardwareConcurrency,
        deviceMemory: browser.deviceMemory,
        maxTouchPoints: browser.maxTouchPoints || 0,
        cookieEnabled: true,
        doNotTrack: null,
        timezone: "Europe/London",
        locale: browser.language,
        plugins: browser.plugins,
        mimeTypes: browser.plugins.length ? [{ type: "application/pdf", suffixes: "pdf" }] : [],
        permissions: {
          notifications: { state: "prompt", permission: "default" }
        },
        screen: browser.screen,
        ...(browser.userAgentData ? { userAgentData: browser.userAgentData } : {}),
        prototypeChecks: { nativeGetterFailures: [] },
        pluginsConsistency: {
          referenceMismatch: false,
          itemOverflowMatchesFirst: true
        }
      },
      automation: {
        present: [],
        webdriver: false,
        cdpSerializationSignal: false
      },
      tells: {
        webdriver: { definedOn: "Navigator.prototype", getterNative: true },
        nativeFunctions: { functionToString: true, permissionsQuery: true },
        documentAutomationKeys: [],
        chromeMajor: null,
        input: { count: 6, untrusted: 0, trustedWhileHidden: 0, trustedWithoutFocus: 0 }
      },
      workers: {
        webWorker: workerProfile,
        iframe: workerProfile,
        serviceWorker: workerProfile
      },
      fingerprints: {
        canvas: { hash: "known-good-canvas-hash" },
        webgl: {
          supported: true,
          vendor: "WebKit",
          renderer: "ANGLE"
        }
      },
      surfaces: {
        performance: {
          samples: [performanceMemorySample()]
        },
        ...(browser.windowGeometry ? { windowGeometry: { samples: browser.windowGeometry, dropped: 0 } } : {}),
        ...(browser.takeoverOverlay ? { takeoverOverlay: browser.takeoverOverlay } : {}),
        ...("sideChrome" in browser ? { sideChrome: browser.sideChrome } : {})
      },
      network: {
        webrtc: {
          candidates: [],
          publicIps: []
        },
        ping: {
          medianMs: 24,
          memorySamples: [performanceMemorySample()]
        }
      },
      consistency: {},
      behavior: activeBehavior
    }
  };
}

function chromePlugins() {
  return [
    { name: "PDF Viewer", filename: "internal-pdf-viewer" },
    { name: "Chrome PDF Viewer", filename: "internal-pdf-viewer" },
    { name: "Chromium PDF Viewer", filename: "internal-pdf-viewer" }
  ];
}

function desktopScreen(width, height) {
  return {
    width,
    height,
    availWidth: width,
    availHeight: height - 40,
    innerWidth: width - 160,
    innerHeight: height - 180,
    outerWidth: width - 160,
    outerHeight: height - 100,
    devicePixelRatio: 2
  };
}

function mobileScreen(width, height) {
  return {
    width,
    height,
    availWidth: width,
    availHeight: height,
    innerWidth: width,
    innerHeight: height - 120,
    outerWidth: width,
    outerHeight: height,
    devicePixelRatio: 3
  };
}

function performanceMemorySample() {
  return {
    t: 5000,
    usedJSHeapSize: 18_000_000,
    totalJSHeapSize: 34_000_000,
    jsHeapSizeLimit: 4_294_967_296,
    usedRatio: 0.005
  };
}
