// SERVER-SIDE lab catalog — the single source of truth on the server for points,
// titles, the static flag fallback, and per-lab container infra. Flags live here
// and NEVER reach the client bundle (js/labs-data.js has none). The client learns
// only points + whether a container exists, via GET /api/labs/catalog.
//
// Add an entry per lab as its vulnerable target is built. `container: null` means
// the lab has no image yet (the UI greys out its launch).
module.exports = {
  1: {
    title: 'Credential Stuffing',
    module: 'auth',
    difficulty: 'easy',
    points: 10,
    flag: 'FLAG{cred_stuffing_pwned}',
    container: { image: 'zaplabs/lab-01', slug: 'cred_stuffing', isolated: false, dir: '01-credential-stuffing' },
  },
  2: {
    title: 'Session Fixation',
    module: 'auth',
    difficulty: 'medium',
    points: 20,
    flag: 'FLAG{session_fixation_static}',
    container: { image: 'zaplabs/lab-02', slug: 'session_fixation', isolated: true, dir: '02-session-fixation' },
  },
  3: {
    title: 'Basic UNION Injection',
    module: 'sqli',
    difficulty: 'easy',
    points: 15,
    flag: 'FLAG{sqli_union_pwned}',
    // Runs a real embedded PostgreSQL alongside the app (so sqlmap & co. work), so
    // it needs a writable rootfs (PGDATA) and a bit more memory than the default
    // hardened profile. Still isolated + cap-drop + no-new-privileges + ephemeral.
    container: {
      image: 'zaplabs/lab-03',
      slug: 'sqli_union',
      isolated: true,
      dir: '03-sql-injection',
      runtime: { memoryMb: 256, readonlyRootfs: false, pidsLimit: 256 },
    },
  },
  4: {
    title: 'Blind SQL Injection',
    module: 'sqli',
    difficulty: 'medium',
    points: 25,
    flag: 'FLAG{blind_sqli_pwned}',
    // Same embedded-PostgreSQL model as lab 03 (real DB so sqlmap can blind-extract),
    // so it inherits the writable-rootfs + larger-memory runtime override. Still
    // isolated + cap-drop + no-new-privileges + ephemeral.
    container: {
      image: 'zaplabs/lab-04',
      slug: 'blind_sqli',
      isolated: true,
      dir: '04-blind-sql-injection',
      runtime: { memoryMb: 256, readonlyRootfs: false, pidsLimit: 256 },
    },
  },
  5: {
    title: 'Second-Order Injection',
    module: 'sqli',
    difficulty: 'hard',
    points: 40,
    flag: 'FLAG{second_order_pwned}',
    // Same embedded-PostgreSQL model as labs 03/04 (real DB so sqlmap works), so it
    // inherits the writable-rootfs + larger-memory runtime override. Still isolated
    // + cap-drop + no-new-privileges + ephemeral.
    container: {
      image: 'zaplabs/lab-05',
      slug: 'second_order_sqli',
      isolated: true,
      dir: '05-second-order-injection',
      runtime: { memoryMb: 256, readonlyRootfs: false, pidsLimit: 256 },
    },
  },
  6: {
    title: 'Reflected XSS',
    module: 'xss',
    difficulty: 'easy',
    points: 10,
    flag: 'FLAG{reflected_xss_pwned}',
    // Runs a headless support-agent bot in REAL Chromium (Playwright) that opens
    // attacker-supplied links so the injected script executes exactly as it would for a
    // human — every XSS vector works, CSP is enforced, HttpOnly is real. Chromium needs
    // a writable rootfs (profile/tmp) and more memory/pids than the hardened default.
    // Still isolated + cap-drop ALL + no-new-privileges + ephemeral.
    container: {
      image: 'zaplabs/lab-06',
      slug: 'reflected_xss',
      isolated: true,
      dir: '06-reflected-xss',
      runtime: { memoryMb: 512, readonlyRootfs: false, pidsLimit: 512 },
    },
  },
  7: {
    title: 'Stored XSS',
    module: 'xss',
    difficulty: 'medium',
    points: 20,
    flag: 'FLAG{stored_xss_pwned}',
    // Runs a headless moderator bot in REAL Chromium (Playwright) that opens the board so
    // a persisted script executes against a privileged user exactly as in a real browser.
    // Chromium needs a writable rootfs + more memory/pids. Still isolated + cap-drop ALL +
    // no-new-privileges + ephemeral. Same profile as lab 06.
    container: {
      image: 'zaplabs/lab-07',
      slug: 'stored_xss',
      isolated: true,
      dir: '07-stored-xss',
      runtime: { memoryMb: 512, readonlyRootfs: false, pidsLimit: 512 },
    },
  },
  8: {
    title: 'DOM-based XSS',
    module: 'xss',
    difficulty: 'medium',
    points: 25,
    flag: 'FLAG{dom_xss_pwned}',
    // Runs a headless reviewer bot in REAL Chromium (Playwright) that opens attacker-
    // supplied /view#… links so the client-side DOM-XSS payload executes exactly as in a
    // real browser. Chromium needs a writable rootfs + more memory/pids. Still isolated +
    // cap-drop ALL + no-new-privileges + ephemeral. Same profile as labs 06/07.
    container: {
      image: 'zaplabs/lab-08',
      slug: 'dom_xss',
      isolated: true,
      dir: '08-dom-xss',
      runtime: { memoryMb: 512, readonlyRootfs: false, pidsLimit: 512 },
    },
  },
  9: {
    title: 'Filter Bypass XSS',
    module: 'xss',
    difficulty: 'hard',
    points: 35,
    flag: 'FLAG{filter_bypass_pwned}',
    // Runs a headless support-admin bot in REAL Chromium (Playwright) that opens reported
    // /s?q=… links so a payload that beats the "Sentinel WAF" executes exactly as in a
    // real browser. Chromium needs a writable rootfs + more memory/pids. Still isolated +
    // cap-drop ALL + no-new-privileges + ephemeral. Same profile as labs 06/07/08.
    container: {
      image: 'zaplabs/lab-09',
      slug: 'filter_bypass_xss',
      isolated: true,
      dir: '09-filter-bypass-xss',
      runtime: { memoryMb: 512, readonlyRootfs: false, pidsLimit: 512 },
    },
  },
  10: {
    title: 'Horizontal Privilege Escalation',
    module: 'broken-access',
    difficulty: 'easy',
    points: 15,
    flag: 'FLAG{idor_pwned}',
    // First non-XSS lab: broken object-level authorization (IDOR). No DB and no victim
    // bot — just Fastify + in-memory objects, so it runs on the DEFAULT hardened runtime
    // (128 MB, read-only rootfs, cap-drop ALL, no-new-privileges, ephemeral). No override.
    container: {
      image: 'zaplabs/lab-10',
      slug: 'idor_horizontal',
      isolated: true,
      dir: '10-idor',
    },
  },
  11: {
    title: 'Vertical Privilege Escalation',
    module: 'broken-access',
    difficulty: 'medium',
    points: 25,
    flag: 'FLAG{privesc_pwned}',
    // Broken function-level authorization (OWASP API #5): a member invokes admin-only
    // endpoints. Like lab 10 it's Fastify + in-memory objects, no DB and no bot, so it runs
    // on the DEFAULT hardened runtime (128 MB, read-only rootfs, cap-drop ALL, ephemeral).
    container: {
      image: 'zaplabs/lab-11',
      slug: 'privesc_vertical',
      isolated: true,
      dir: '11-vertical-privesc',
    },
  },
  12: {
    title: 'Unrestricted File Upload',
    module: 'file-upload',
    difficulty: 'easy',
    points: 10,
    flag: 'FLAG{unrestricted_upload_pwned}',
    // Runs uploaded "report" files server-side (upload → RCE). Fastify + in-memory, no DB and
    // no bot, so it runs on the DEFAULT hardened runtime (128 MB, read-only rootfs + writable
    // /tmp for uploads, cap-drop ALL, no-new-privileges, ephemeral). No override.
    container: {
      image: 'zaplabs/lab-12',
      slug: 'unrestricted_upload',
      isolated: true,
      dir: '12-unrestricted-upload',
    },
  },
  13: {
    title: 'Content-Type Bypass',
    module: 'file-upload',
    difficulty: 'medium',
    points: 20,
    flag: 'FLAG{content_type_bypass_pwned}',
    // Runs a real Chromium moderator bot (Playwright) that opens reported uploads at /u/:id, so
    // uploaded active content (HTML/SVG) executes exactly as in a human's browser. Chromium needs
    // a writable rootfs + more memory/pids. Still isolated + cap-drop ALL + no-new-privileges +
    // ephemeral. Same profile as labs 06–09; inherits the shared zaplabs/base-chromium image.
    container: {
      image: 'zaplabs/lab-13',
      slug: 'content_type_bypass',
      isolated: true,
      dir: '13-content-type-bypass',
      runtime: { memoryMb: 512, readonlyRootfs: false, pidsLimit: 512 },
    },
  },
  14: {
    title: 'Basic Directory Traversal',
    module: 'path-traversal',
    difficulty: 'easy',
    points: 10,
    flag: 'FLAG{directory_traversal_pwned}',
    // Path-traversal file reader (GET /api/read?path=). Fastify + in-memory, no DB and no bot, so
    // it runs on the DEFAULT hardened runtime (128 MB, read-only rootfs + writable /tmp for the
    // seeded document store, cap-drop ALL, no-new-privileges, ephemeral). No override.
    container: {
      image: 'zaplabs/lab-14',
      slug: 'directory_traversal',
      isolated: true,
      dir: '14-directory-traversal',
    },
  },
  15: {
    title: 'Null Byte Bypass',
    module: 'path-traversal',
    difficulty: 'medium',
    points: 20,
    flag: 'FLAG{null_byte_bypass_pwned}',
    // Appended-extension reader (GET /api/read?doc=; reads reports/<name>.txt). Defeat the appended
    // `.txt` with a null byte to read a non-report file (secret.cfg = the flag). Fastify + in-memory,
    // no DB/bot → DEFAULT hardened runtime (writable /tmp for the seeded reports). No override.
    container: {
      image: 'zaplabs/lab-15',
      slug: 'null_byte_bypass',
      isolated: true,
      dir: '15-null-byte-bypass',
    },
  },
  16: {
    title: 'Basic OS Command Injection',
    module: 'cmd-injection',
    difficulty: 'medium',
    points: 25,
    flag: 'FLAG{command_injection_pwned}',
    // Shell-out diagnostics (GET /api/check?host=; runs `nslookup <host>` via child_process.exec).
    // Inject shell metacharacters to run cat /tmp/flag.txt. Fastify + in-memory, no DB/bot → DEFAULT
    // hardened runtime (writable /tmp for the flag file). ISOLATED so an injected command has no egress.
    container: {
      image: 'zaplabs/lab-16',
      slug: 'command_injection',
      isolated: true,
      dir: '16-command-injection',
    },
  },
  17: {
    title: 'Blind Command Injection',
    module: 'cmd-injection',
    difficulty: 'hard',
    points: 30,
    flag: 'FLAG{blind_command_injection_pwned}',
    // Blind shell-out (POST /api/monitor; runs `nslookup <host>` but returns no output). Exfiltrate
    // the flag out-of-band via an injected wget beacon to the in-lab /collect. Fastify + in-memory,
    // no DB/bot → DEFAULT hardened runtime (writable /tmp). ISOLATED so the beacon stays in-lab.
    container: {
      image: 'zaplabs/lab-17',
      slug: 'blind_command_injection',
      isolated: true,
      dir: '17-blind-command-injection',
    },
  },
  18: {
    title: 'SSRF: Internal Service Discovery',
    module: 'ssrf',
    difficulty: 'medium',
    points: 25,
    flag: 'FLAG{ssrf_internal_discovery_pwned}',
    // Server-side URL fetcher (POST /api/fetch). An internal service on loopback:8081 (not published)
    // holds the flag at /admin/keys; SSRF to it. Fastify + Node global fetch, no DB/bot → DEFAULT
    // hardened runtime. ISOLATED so the only reachable target is the in-container internal service.
    container: {
      image: 'zaplabs/lab-18',
      slug: 'ssrf_internal_discovery',
      isolated: true,
      dir: '18-ssrf-internal-discovery',
    },
  },
  19: {
    title: 'JWT Authentication Bypass',
    module: 'auth',
    difficulty: 'hard',
    points: 30,
    flag: 'FLAG{jwt_auth_bypass_pwned}',
    // JWT session (hand-rolled verify with node:crypto). Forge an admin token via alg:none / weak
    // HMAC secret / RS256-HS256 confusion. GET /api/admin/flag needs role=admin. Fastify + in-memory,
    // no DB/bot → DEFAULT hardened runtime. ISOLATED.
    container: {
      image: 'zaplabs/lab-19',
      slug: 'jwt_auth_bypass',
      isolated: true,
      dir: '19-jwt-auth-bypass',
    },
  },
  20: {
    title: 'Business Logic / Price Manipulation',
    module: 'broken-access',
    difficulty: 'hard',
    points: 45,
    flag: 'FLAG{price_manipulation_pwned}',
    // Cartflow store checkout. Buy the 500-credit Vault Pass with only 100 credits by breaking
    // business logic: client-trusted unitPrice (low), unbounded discountPercent (medium), and a
    // check-then-act RACE on the single-use WELCOME promo (high). Fastify + in-memory, no DB/bot →
    // DEFAULT hardened runtime. ISOLATED. The capstone (highest points).
    container: {
      image: 'zaplabs/lab-20',
      slug: 'price_manipulation',
      isolated: true,
      dir: '20-price-manipulation',
    },
  },
};
