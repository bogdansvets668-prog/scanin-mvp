(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));

  const normalize = (s) =>
    String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase('sk-SK');

  const formatDate = (s) => {
    try {
      return new Intl.DateTimeFormat('sk-SK', { dateStyle: 'medium' }).format(new Date(s));
    } catch {
      return '';
    }
  };

  function skPlural(n, one, few, many) {
    const abs = Math.abs(Number(n) || 0);
    if (abs === 1) return `${n} ${one}`;
    if (abs >= 2 && abs <= 4) return `${n} ${few}`;
    return `${n} ${many}`;
  }

  const YEAR_LABELS = {
    1: '1. ročník Bc.',
    2: '2. ročník Bc.',
    3: '3. ročník Bc.',
    4: '4. ročník Bc.',
    5: '1. ročník Ing.',
    6: '2. ročník Ing.',
    7: 'PhD.',
  };
  const YEAR_OPTIONS = [1, 2, 3, 4, 5, 6, 7];
  const yearLabel = (y) => YEAR_LABELS[Number(y)] || `${Number(y) || 1}. ročník Bc.`;

  const SIMILAR_STOP_WORDS = new Set([
    'ako', 'ale', 'alebo', 'ani', 'asi', 'aby', 'bez', 'bol', 'bola', 'bolo', 'bude',
    'cez', 'cim', 'dal', 'ich', 'ide', 'iba', 'iny', 'ina', 'ine', 'jeho', 'jej', 'jemu',
    'kam', 'kde', 'ked', 'kedy', 'kto', 'ktory', 'ktora', 'ktore', 'len', 'lebo', 'mam',
    'mame', 'mas', 'mat', 'medzi', 'mne', 'moj', 'moja', 'moje', 'moze', 'mozem', 'musi',
    'nad', 'nam', 'nas', 'nez', 'nie', 'niekto', 'nic', 'pod', 'pre', 'preco', 'pred',
    'pri', 'prosim', 'sme', 'som', 'ste', 'tak', 'tam', 'ten', 'tento', 'tato', 'toto',
    'tie', 'vam', 'vas', 'velmi', 'viac', 'vsetko', 'the', 'and', 'for', 'how', 'with',
    'from', 'that', 'this',
  ]);

  const preferredTheme = () => {
    try {
      return localStorage.getItem('scanin_theme_v2') || 'light';
    } catch {
      return 'light';
    }
  };

  let activeTheme = preferredTheme();
  document.body.dataset.theme = activeTheme;

  function setTheme(t) {
    activeTheme = t === 'dark' ? 'dark' : 'light';
    document.body.dataset.theme = activeTheme;
    try {
      localStorage.setItem('scanin_theme_v2', activeTheme);
    } catch {}
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = activeTheme === 'dark' ? '#11261f' : '#176a51';
  }

  function toast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => el.classList.remove('show'), 3600);
  }

  const urlParams = new URLSearchParams(window.location.search);
  const ENTRY_MODE = urlParams.get('entry') || '';

  const S = {
    view: 'auth',
    authTab: ENTRY_MODE === 'qr' ? 'register' : 'login',
    authError: '',
    pendingVerification: null,
    qrEntry: ENTRY_MODE === 'qr',
    qrTargetUrl: `${window.location.origin}/?entry=qr`,
    config: {
      allowGuestMode: true,
      googleClientId: '',
      allowDemoGoogle: false,
      allowedEmailDomains: ['student.tuke.sk'],
      requireEmailVerification: true,
    },
    user: null,
    isGuest: false,
    subjects: [],
    mySubjectIds: [],
    mySubjectTerms: {},
    questions: [],
    profiles: [],
    requests: [],
    messages: [],
    meetings: [],
    readAt: {},
    requestSeen: {},
    subjectId: null,
    questionId: null,
    mentorId: null,
    requestId: null,
    subjectQuery: '',
    questionQuery: '',
    term: 'Všetky',
    filter: 'all',
    mentorSubject: 'all',
    mentorEdit: null,
    mentorEditOwner: null,
    catalogFaculty: 'all',
    ics: [],
    importNotice: '',
  };

  async function api(url, options = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      ...options,
    });
    let data = {};
    try {
      data = await res.json();
    } catch {}
    if (!res.ok) {
      const err = new Error(data.error || `Chyba ${res.status}`);
      err.status = res.status;
      err.code = data.code;
      throw err;
    }
    return data;
  }

  function applyBootstrapData(data) {
    S.user = data.user;
    S.isGuest = Boolean(data.isGuest);
    S.config = data.config || S.config;
    S.subjects = data.subjects || [];
    S.mySubjectIds = data.mySubjectIds || [];
    S.mySubjectTerms = data.mySubjectTerms || {};
    S.questions = data.questions || [];
    S.profiles = data.profiles || [];
    S.requests = data.requests || [];
    S.messages = data.messages || [];
    S.meetings = data.meetings || [];
    S.readAt = data.readAt || {};
    S.requestSeen = data.requestSeen || {};
  }

  async function loadBootstrap() {
    applyBootstrapData(await api('/api/bootstrap'));
  }

  function nav(view, extras = {}) {
    Object.assign(S, extras);
    S.view = view;
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function requireRegistered(actionLabel) {
    if (!S.isGuest && S.user) return true;
    const femActions = new Set(['Táto sekcia', 'Úprava predmetov', 'Zmena stavu otázky', 'Žiadosť o pomoc mentorovi']);
    const mascActions = new Set(['Súkromný chat', 'Import rozvrhu', 'Profil mentora']);
    const plurActions = new Set(['Žiadosti o pomoc', 'Súkromné správy', 'Stretnutia']);
    const avail = femActions.has(actionLabel)
      ? 'je dostupná'
      : mascActions.has(actionLabel)
        ? 'je dostupný'
        : plurActions.has(actionLabel)
          ? 'sú dostupné'
          : 'je dostupné';
    toast(`${actionLabel} ${avail} až po registrácii alebo prihlásení.`);
    S.authTab = 'register';
    const verb = plurActions.has(actionLabel) ? 'vyžadujú' : 'vyžaduje';
    S.authError = `${actionLabel} ${verb} účet. Zaregistruj sa alebo sa prihlás nižšie.`;
    nav('auth');
    return false;
  }

  // Helpers matching original ScanIn data semantics
  const getSubject = (sid) => S.subjects.find((s) => s.id === sid);
  const getQuestion = (qid) => S.questions.find((q) => q.id === qid);
  const mine = (s) => S.mySubjectIds.includes(s.id);
  const countAnswered = (q) => q.answers?.length || 0;
  const profileById = (pid) => S.profiles.find((p) => p.id === pid);
  const who = () => S.user || profileById(S.user?.id);
  const requestById = (rid) => S.requests.find((r) => r.id === rid);
  const accepted = (r) => r && r.status === 'Prijatá';
  const party = (r) => S.user && r && (r.studentId === S.user.id || r.mentorId === S.user.id);
  const buddy = (r) =>
    profileById(r.studentId === S.user?.id ? r.mentorId : r.studentId);

  function subjectPeriod(s) {
    return S.mySubjectTerms[s.id] || s.term || 'Neurčené';
  }

  function facultyOfSubject(s) {
    return s.faculty || ((s.id || '').startsWith('tuke-') ? s.id.split('-')[1] || '' : '');
  }

  function activeFaculty() {
    return S.catalogFaculty || 'all';
  }

  function visibleCatalog(s) {
    const f = activeFaculty();
    if (s.createdBy && s.createdBy !== S.user?.id) return false;
    if (mine(s)) return true;
    if (f === 'recommended') {
      const p = who();
      const ownIds = new Set(profileById(p?.id)?.subjectIds || []);
      if (ownIds.has(s.id)) return true;
      const words = [...ownIds]
        .map((id) => getSubject(id))
        .filter(Boolean)
        .flatMap((v) =>
          normalize(v.title)
            .split(/[^a-z0-9]+/)
            .filter((x) => x.length >= 5)
        );
      return (
        !!facultyOfSubject(s) &&
        facultyOfSubject(s) === (p?.faculty || 'FEI') &&
        words.some((w) => normalize(s.title).includes(w))
      );
    }
    return f === 'all' ? true : facultyOfSubject(s) === f;
  }

  function catalogSearch(query, fac = 'all', limit = 24) {
    const q = normalize(query.trim());
    if (q.length < 2) return [];
    return S.subjects
      .filter((s) => s.catalog && (fac === 'all' || s.faculty === fac) && normalize(s.title).includes(q))
      .slice(0, limit);
  }

  function unreadFor() {
    if (!S.user) return { pending: 0, messages: 0, meetings: 0 };
    const pid = S.user.id;
    const pending = S.requests.filter(
      (r) => r.mentorId === pid && r.status === 'Čaká na prijatie' && !S.requestSeen[`${pid}:${r.id}`]
    ).length;
    const messages = S.requests
      .filter((r) => (r.studentId === pid || r.mentorId === pid) && accepted(r))
      .reduce(
        (n, r) =>
          n +
          S.messages.filter(
            (msg) =>
              msg.requestId === r.id &&
              msg.senderId !== pid &&
              !msg.deleted &&
              (!S.readAt[`${pid}:${r.id}`] || msg.createdAt > S.readAt[`${pid}:${r.id}`])
          ).length,
        0
      );
    const meetings = S.meetings.filter((mt) => {
      const r = requestById(mt.requestId);
      return r && mt.status === 'Navrhnuté' && mt.proposerId !== pid && (r.studentId === pid || r.mentorId === pid);
    }).length;
    return { pending, messages, meetings };
  }

  const action = (label, cmd, cls = 'secondary') =>
    `<button type="button" class="btn ${cls}" data-act="${esc(cmd)}">${label}</button>`;

  const empty = (t) => `<div class="empty">${t}</div>`;

  const cardSubject = (s) => `
    <article class="card click" tabindex="0" role="button" data-act="subject:${esc(s.id)}">
      <div class="between">
        <div>
          <h3>${esc(s.title)}</h3>
          <div class="meta">${esc(subjectPeriod(s))}${s.faculty ? ` · ${esc(s.faculty)}` : ''}</div>
        </div>
        <span class="badge ${mine(s) ? '' : 'muted'}">${mine(s) ? 'Môj predmet' : 'Zobraziť'}</span>
      </div>
      ${
        mine(s)
          ? `<div class="actions" style="margin-top:10px">
               <button type="button" class="btn danger small" data-act="remove-subject:${esc(s.id)}">Odstrániť z mojich predmetov</button>
             </div>`
          : ''
      }
    </article>`;

  const cardQ = (q) => `
    <article class="card click" tabindex="0" role="button" data-act="question:${esc(q.id)}">
      <div class="between">
        <span class="pill">${esc(getSubject(q.subjectId)?.title || 'Predmet')}</span>
        <span class="badge ${q.solved ? 'done' : 'muted'}">${q.solved ? 'Vyriešené' : 'Otvorené'}</span>
      </div>
      <h3 style="margin-top:12px">${esc(q.title)}</h3>
      <p>${esc(q.body).slice(0, 185)}</p>
      <div class="meta">${esc(q.author)} · ${formatDate(q.createdAt)} · ${skPlural(countAnswered(q), 'odpoveď', 'odpovede', 'odpovedí')}</div>
    </article>`;

  // ==================== AUTH & QR VIEWS ====================

  function authView() {
    const tab = S.authTab;
    const gConfigured = Boolean(S.config.googleClientId);
    const gDemo = Boolean(S.config.allowDemoGoogle);
    const domains = S.config.allowedEmailDomains || [];
    const studentOnly = domains.length === 1 && domains[0] === 'student.tuke.sk';
    const domainHint = domains.length
      ? `Povolené sú iba študentské e-maily (${domains.map((d) => '@' + d).join(', ')}).`
      : '';

    if (S.pendingVerification) {
      const pv = S.pendingVerification;
      return `
        <div class="auth-wrap">
          <div class="auth-card">
            <div class="between">
              <div class="logo">ScanIn<small>OVERENIE ŠTUDENTA TUKE</small></div>
              <button type="button" class="mini-button theme-toggle" data-act="theme">${activeTheme === 'dark' ? 'Svetlá' : 'Tmavá'}</button>
            </div>
            <div class="note" style="margin-top:16px">
              <strong>Zadaj overovací kód</strong>
              <p style="margin:4px 0 0">${
                pv.delivered
                  ? `Poslali sme 6-miestny kód na študentskú adresu <strong>${esc(pv.email)}</strong>.`
                  : `Overujeme študentskú adresu <strong>${esc(pv.email)}</strong>.`
              }</p>
            </div>
            ${
              pv.previewCode
                ? `<div class="note" style="background:#fff9ec;border-color:#eed6a1;color:#6e4f12">
                     <strong>Testovací režim (bez nastaveného e-mailového servera):</strong>
                     <p style="margin:4px 0 0">Overovací kód: <strong style="font-size:18px;letter-spacing:2px">${esc(pv.previewCode)}</strong></p>
                   </div>`
                : ''
            }
            ${S.authError ? `<div class="note" style="background:#fff1f3;border-color:#f5d7dc;color:#8e253b">${esc(S.authError)}</div>` : ''}
            <form id="verifyEmailForm">
              <label class="field">
                <span>6-miestny kód z e-mailu *</span>
                <input name="code" inputmode="numeric" pattern="\\d{6}" maxlength="6" required autocomplete="one-time-code" placeholder="123456" style="font-size:24px;letter-spacing:6px;text-align:center;font-weight:800">
              </label>
              <button class="btn" type="submit" style="width:100%">Overiť kód a vytvoriť účet</button>
            </form>
            <div class="actions" style="justify-content:space-between;margin-top:14px">
              ${action('Poslať kód znova', 'resend-code', 'secondary small')}
              ${action('← Zmeniť údaje', 'cancel-verify', 'ghost small')}
            </div>
          </div>
        </div>
      `;
    }

    return `
      <div class="auth-wrap">
        <div class="auth-card">
          <div class="between">
            <div class="logo">ScanIn<small>ŠTUDENTI POMÁHAJÚ ŠTUDENTOM</small></div>
            <button type="button" class="mini-button theme-toggle" data-act="theme">${activeTheme === 'dark' ? 'Svetlá' : 'Tmavá'}</button>
          </div>

          ${
            S.qrEntry
              ? `<div class="note" style="margin-top:16px">
                   <strong>Vstup cez QR kód</strong>
                   <p style="margin:4px 0 0">Naskenoval/a si QR kód ScanIn. Zaregistruj sa svojím študentským e-mailom TUKE alebo sa prihlás — pri ďalšom skene ťa prehliadač prihlási automaticky.</p>
                 </div>`
              : `<p class="sub" style="margin-top:14px">Prihlás sa alebo si vytvor overený študentský účet TUKE pre prístup k otázkam, predmetom a mentorom.</p>`
          }

          ${S.authError ? `<div class="note" style="background:#fff1f3;border-color:#f5d7dc;color:#8e253b">${esc(S.authError)}</div>` : ''}

          <div class="auth-tabs" role="tablist">
            <button type="button" role="tab" class="${tab === 'register' ? 'active' : ''}" data-act="auth-tab:register">Registrácia</button>
            <button type="button" role="tab" class="${tab === 'login' ? 'active' : ''}" data-act="auth-tab:login">Prihlásenie</button>
          </div>

          ${
            tab === 'register'
              ? `<form id="registerForm">
                   <label class="field">
                     <span>Meno a priezvisko *</span>
                     <input name="name" required minlength="2" maxlength="60" placeholder="Napr. Jana Nováková">
                   </label>
                   <label class="field">
                     <span>${studentOnly ? 'Študentský e-mail TUKE (@student.tuke.sk) *' : 'Univerzitný e-mail *'}</span>
                     <input name="email" type="email" required maxlength="120" placeholder="meno.priezvisko@student.tuke.sk">
                     ${domainHint ? `<small class="meta" style="display:block;margin-top:6px">${esc(domainHint)}${S.config.requireEmailVerification ? ' Na e-mail pošleme overovací kód.' : ''}</small>` : ''}
                   </label>
                   <label class="field">
                     <span>Heslo (min. 6 znakov) *</span>
                     <input name="password" type="password" required minlength="6" maxlength="100" placeholder="••••••••">
                   </label>
                   <div class="line">
                     <label class="field" style="flex:1;min-width:130px;margin:0">
                       <span>Fakulta</span>
                       <select name="faculty">
                         <option value="FEI">FEI</option>
                         <option value="FBERG">FBERG</option>
                         <option value="SvF">SvF</option>
                       </select>
                     </label>
                     <label class="field" style="flex:1;min-width:130px;margin:0">
                       <span>Ročník</span>
                       <select name="year">
                         ${YEAR_OPTIONS.map((n) => `<option value="${n}">${YEAR_LABELS[n]}</option>`).join('')}
                       </select>
                     </label>
                   </div>
                   <button class="btn" type="submit" style="width:100%;margin-top:16px">Vytvoriť účet a vstúpiť</button>
                 </form>`
              : `<form id="loginForm">
                   <label class="field">
                     <span>E-mail *</span>
                     <input name="email" type="email" required maxlength="120" placeholder="jana@student.tuke.sk">
                   </label>
                   <label class="field">
                     <span>Heslo *</span>
                     <input name="password" type="password" required maxlength="100" placeholder="••••••••">
                   </label>
                   <button class="btn" type="submit" style="width:100%;margin-top:8px">Prihlásiť sa</button>
                 </form>`
          }

          ${
            S.config.allowGuestMode
              ? `<div class="divider">alebo</div>
                 <div style="text-align:center">
                   <button type="button" class="btn ghost" style="width:100%" data-act="enter-guest">
                     Pokračovať bez registrácie (obmedzený režim)
                   </button>
                   <p class="meta" style="margin:4px 0 0">Ako hosť si môžeš prezerať predmety a otázky, no nemôžeš písať ani kontaktovať mentorov.</p>
                 </div>`
              : ''
          }

          <div style="margin-top:18px;text-align:center">
            <button type="button" class="btn ghost small" data-act="open-qr-public">Zobraziť QR kód aplikácie</button>
          </div>
        </div>
      </div>
    `;
  }

  function qrPage() {
    let svgHtml = '';
    try {
      svgHtml = window.ScanInQR.renderQrSvg(S.qrTargetUrl, 240);
    } catch (err) {
      svgHtml = `<div class="empty">${esc(err.message)}</div>`;
    }

    return `
      <div class="eyebrow">Vstup cez QR kód</div>
      <h1 class="title">QR kód pre ScanIn</h1>
      <p class="sub">Naskenuj tento QR kód telefónom. Ak už je študent prihlásený, dostane sa priamo do aplikácie; nový používateľ uvidí obrazovku registrácie.</p>

      <div class="card" style="text-align:center">
        <div class="qr-box" id="qrSvgBox">${svgHtml}</div>
        <p class="meta" style="margin-top:12px;word-break:break-all">${esc(S.qrTargetUrl)}</p>
        <div class="actions" style="justify-content:center">
          ${action('↓ Stiahnuť QR (SVG)', 'download-qr', '')}
          ${action('Simulovať vstup z QR (nový používateľ)', 'simulate-qr', 'secondary')}
        </div>
      </div>

      <div class="card">
        <h3>Upraviť cieľovú adresu QR kódu</h3>
        <p class="sub">Ak prezentuješ aplikáciu na lokálnej Wi‑Fi sieti, nahraď <code>localhost</code> IP adresou počítača (napr. <code>http://192.168.1.25:3000/?entry=qr</code>).</p>
        <label class="field">
          <span>URL adresa v QR kóde</span>
          <input id="qrUrlInput" value="${esc(S.qrTargetUrl)}" placeholder="https://.../scanin/?entry=qr">
        </label>
        <div class="actions">
          ${action('Aktualizovať QR', 'update-qr-url', 'secondary')}
        </div>
      </div>
    `;
  }

  // ==================== APP PAGES ====================

  function home() {
    const subjects = S.subjects.filter(mine);
    const waiting = S.questions
      .filter((q) => !q.solved)
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const u = unreadFor();
    const firstName = S.user ? S.user.name.split(' ')[0] : 'hosť';

    return `
      <div class="eyebrow">Tvoje štúdium · ScanIn</div>
      <h1 class="title">Ahoj, ${esc(firstName)}!</h1>
      <p class="sub">Nerozumieš predmetu? Opýtaj sa ľudí, ktorí ho už zvládli.</p>
      ${
        !S.isGuest && u.messages + u.pending + u.meetings
          ? `<div class="note">
               Máš ${skPlural(u.messages + u.pending + u.meetings, 'nové upozornenie', 'nové upozornenia', 'nových upozornení')}.
               ${action('Otvoriť správy', 'nav:messages', 'small')}
               ${action('Žiadosti', 'nav:requests', 'secondary small')}
               ${action('Stretnutia', 'nav:meetings', 'secondary small')}
             </div>`
          : ''
      }
      <div class="hero">
        <div>
          <h2>Od otázky k pomoci.</h2>
          <p>Predmety, otázky a študijná pomoc na jednom mieste. Bez ďalšej aplikácie.</p>
          <div class="actions">
            ${action('+ Položiť otázku', 'nav:newquestion', 'secondary')}
            ${action('Moje predmety', 'nav:subjects', 'secondary')}
          </div>
        </div>
      </div>
      <div class="stats">
        <div class="stat"><strong>${S.mySubjectIds.length}</strong><span>Moje predmety</span></div>
        <div class="stat"><strong>${S.questions.length}</strong><span>Otázky</span></div>
        <div class="stat"><strong>${S.questions.filter((q) => q.solved).length}</strong><span>Vyriešené</span></div>
      </div>
      <div class="between">
        <h2 class="section">Moje predmety</h2>
        ${action('Všetky predmety', 'nav:subjects', 'ghost small')}
      </div>
      ${
        subjects.length
          ? subjects.slice(0, 3).map(cardSubject).join('')
          : `<div class="note">
               <strong>${S.isGuest ? 'Režim hosťa' : 'Ešte nemáš predmety.'}</strong>
               <p>${
                 S.isGuest
                   ? 'Prihlás sa alebo sa zaregistruj, aby si si mohol/a pridať svoje predmety a importovať rozvrh.'
                   : 'Pridaj si predmet ručne alebo importuj rozvrh vo formáte .ics / .csv / .docx / .pdf.'
               }</p>
               ${S.isGuest ? action('Registrovať sa / Prihlásiť sa', 'go-auth', 'small') : action('Pridať rozvrh', 'nav:schedule', 'small')}
             </div>`
      }
      <div class="between">
        <h2 class="section">Otázky, ktoré čakajú na pomoc</h2>
        ${action('Hľadať otázky', 'nav:questions', 'ghost small')}
      </div>
      ${waiting.length ? waiting.slice(0, 4).map(cardQ).join('') : empty('Všetky otázky sú vyriešené alebo zatiaľ neexistujú.')}
      <p class="footer">ScanIn · študenti pomáhajú študentom.</p>
    `;
  }

  function subjectSuggestions() {
    const q = normalize(S.subjectQuery.trim());
    if (q.length < 2) {
      return '<div class="catalog-badge">Začni písať názov predmetu (aspoň 2 znaky).</div>';
    }
    const matches = S.subjects
      .filter(
        (s) =>
          visibleCatalog(s) &&
          normalize(s.title).includes(q) &&
          (S.term === 'Všetky' || subjectPeriod(s) === S.term)
      )
      .slice(0, 12);

    return matches.length
      ? matches
          .map(
            (s) =>
              `<button type="button" data-act="subject:${esc(s.id)}"><strong>${esc(s.title)}</strong><small>${
                mine(s) ? 'Môj predmet' : esc(subjectPeriod(s))
              }${s.faculty ? ` · ${esc(s.faculty)}` : ''}</small></button>`
          )
          .join('')
      : '<div class="catalog-badge">Žiadny predmet sa nenašiel. Môžeš ho pridať ručne.</div>';
  }

  function subjects() {
    const personal = S.subjects.filter(mine);
    const fac = activeFaculty();
    const facChips = [
      ['all', 'Všetky fakulty'],
      ['FEI', 'FEI'],
      ['SvF', 'SvF'],
      ['FBERG', 'FBERG'],
      ...(S.user?.isMentor ? [['recommended', 'Odporúčané']] : []),
    ];
    return `
      <div class="eyebrow">Moje štúdium</div>
      <h1 class="title">Predmety</h1>
      <p class="sub">Zobrazujú sa tvoje pridané predmety. Ďalšie vyhľadaj v katalógu TUKE pomocou poľa nižšie.</p>
      <div class="actions">
        ${action('Pridať rozvrh', 'nav:schedule')}
        ${action('+ Pridať predmet', 'nav:newsubject')}
      </div>
      <h2 class="section">Moje predmety (${personal.length})</h2>
      ${personal.length ? personal.map(cardSubject).join('') : empty('Zatiaľ nemáš žiadne predmety. Pridaj ich ručne alebo nahraj rozvrh.')}
      <h2 class="section">Vyhľadať predmet</h2>
      <div class="actions" id="subjectFaculties">
        ${facChips
          .map(([code, label]) => `<button type="button" class="chip ${fac === code ? 'on' : ''}" data-act="faculty:${esc(code)}">${esc(label)}</button>`)
          .join('')}
      </div>
      <label class="field">
        <span>Názov predmetu</span>
        <input id="subjectSearch" value="${esc(S.subjectQuery)}" placeholder="Začni písať, napr. matematika…" autocomplete="off">
      </label>
      <div class="actions" id="terms">
        ${['Všetky', 'Aktuálny semester', 'Budúci rok']
          .map((t) => `<button type="button" class="chip ${S.term === t ? 'on' : ''}" data-act="term:${esc(t)}">${esc(t)}</button>`)
          .join('')}
      </div>
      <div id="subjectResults" class="autocomplete" role="listbox" aria-live="polite">${subjectSuggestions()}</div>
    `;
  }

  function subject() {
    const s = getSubject(S.subjectId);
    if (!s) return empty('Predmet neexistuje.');
    const qs = S.questions.filter((q) => q.subjectId === s.id);
    return `
      <div class="eyebrow">Predmet</div>
      <h1 class="title">${esc(s.title)}</h1>
      <p class="sub">${esc(subjectPeriod(s))}${s.faculty ? ` · ${esc(s.faculty)}` : ''}</p>
      <div class="actions">
        ${action(mine(s) ? '✓ Predmet v mojom zozname' : '+ Pridať medzi moje predmety', `toggle-subject:${s.id}`, mine(s) ? 'secondary' : '')}
        ${action('+ Položiť otázku', `new-question:${s.id}`)}
        ${mine(s) ? action('Odstrániť z mojich predmetov', `remove-subject:${s.id}`, 'danger small') : ''}
        ${action('← Predmety', 'nav:subjects', 'ghost')}
      </div>
      <div class="between">
        <h2 class="section">Otázky k predmetu</h2>
        <span class="badge">${skPlural(qs.length, 'otázka', 'otázky', 'otázok')}</span>
      </div>
      ${qs.length ? qs.map(cardQ).join('') : empty('Zatiaľ bez otázok. Buď prvý, kto sa opýta.')}
    `;
  }

  function newSubject() {
    if (!requireRegistered('Pridanie predmetu')) return '';
    return `
      <div class="eyebrow">Predmety · TUKE</div>
      <h1 class="title">Pridať predmet</h1>
      <p class="sub">Začni písať názov a vyber predmet z ponuky. Ak ho nenájdeš, môžeš zadaný názov pridať.</p>
      <form id="subjectForm" class="card">
        <label class="field">
          <span>Fakulta</span>
          <select id="catalogFaculty">
            <option value="all" selected>Všetky fakulty</option>
            <option value="FEI">FEI</option>
            <option value="FBERG">FBERG</option>
            <option value="SvF">SvF</option>
          </select>
        </label>
        <label class="field">
          <span>Názov predmetu *</span>
          <input required id="catalogInput" name="title" maxlength="130" autocomplete="off" placeholder="Napr. Matematika alebo geológia">
        </label>
        <div id="catalogSuggestions" class="autocomplete" role="listbox">
          <div class="catalog-badge">Napíš aspoň 2 znaky pre návrhy predmetov.</div>
        </div>
        <label class="field">
          <span>Obdobie</span>
          <select name="term">
            <option>Aktuálny semester</option>
            <option>Budúci rok</option>
            <option>Neurčené</option>
          </select>
        </label>
        <div class="actions">
          <button class="btn" type="submit">Pridať predmet</button>
          ${action('Zrušiť', 'nav:subjects', 'secondary')}
        </div>
      </form>
    `;
  }

  function questionList() {
    const qs = S.questions.filter((q) => {
      const s = getSubject(q.subjectId);
      const matchesQ =
        !S.questionQuery ||
        `${q.title} ${q.body} ${s?.title || ''}`.toLocaleLowerCase().includes(S.questionQuery.toLocaleLowerCase());
      const matchesFilter =
        S.filter === 'all' || (S.filter === 'open' && !q.solved) || (S.filter === 'solved' && q.solved);
      return matchesQ && matchesFilter;
    });

    return `
      <div class="eyebrow">Verejná diskusia</div>
      <h1 class="title">Otázky a odpovede</h1>
      <p class="sub">Vyhľadaj otázku k predmetu, pomôž spolužiakovi alebo založ novú diskusiu.</p>
      <div class="actions">
        ${action('+ Položiť otázku', 'nav:newquestion', '')}
        ${action('Moje predmety', 'nav:subjects')}
      </div>
      <label class="field">
        <span>Vyhľadávanie v otázkach</span>
        <input id="questionSearch" placeholder="Hľadať podľa témy, otázky alebo predmetu…" value="${esc(S.questionQuery)}" autocomplete="off">
      </label>
      <div class="actions">
        ${[
          ['all', 'Všetky'],
          ['open', 'Otvorené'],
          ['solved', 'Vyriešené'],
        ]
          .map(([key, txt]) => `<button type="button" data-act="filter:${key}" class="chip ${S.filter === key ? 'on' : ''}">${txt}</button>`)
          .join('')}
      </div>
      <div id="questionResults">${qs.length ? qs.map(cardQ).join('') : empty('Žiadne otázky nezodpovedajú vyhľadávaniu.')}</div>
    `;
  }

  function newQuestion() {
    if (!requireRegistered('Položenie otázky')) return '';
    const sid = S.subjectId && getSubject(S.subjectId) ? S.subjectId : S.mySubjectIds[0] || S.subjects[0]?.id;
    return `
      <div class="eyebrow">Verejná diskusia</div>
      <h1 class="title">Položiť otázku</h1>
      <p class="sub">Napíš konkrétne, s čím potrebuješ pomôcť. Otázka sa zobrazí všetkým študentom.</p>
      <form id="questionForm" class="card">
        <label class="field">
          <span>Predmet *</span>
          <select name="subjectId" id="newQuestionSubject" required>
            ${S.subjects
              .map((s) => `<option value="${esc(s.id)}" ${s.id === sid ? 'selected' : ''}>${esc(s.title)}</option>`)
              .join('')}
          </select>
        </label>
        <label class="field">
          <span>Názov otázky *</span>
          <input name="title" id="newQuestionTitle" maxlength="160" required placeholder="Napr. Ako vypočítať deriváciu?" autocomplete="off">
          <div id="similarQuestions" class="autocomplete" aria-live="polite" style="display:none"></div>
        </label>
        <label class="field">
          <span>Popis problému *</span>
          <textarea name="body" required maxlength="4000" placeholder="Čomu presne nerozumieš? Čo si už skúšal/a?"></textarea>
        </label>
        <div class="actions">
          <button class="btn" type="submit">Zverejniť otázku</button>
          ${action('Zrušiť', 'nav:questions')}
        </div>
      </form>
    `;
  }

  function showSimilarQuestions(text) {
    const box = $('similarQuestions');
    if (!box) return;
    const q = normalize(text).trim();
    if (q.length < 3) {
      box.style.display = 'none';
      box.innerHTML = '';
      return;
    }
    const words = q
      .split(/[^a-z0-9]+/)
      .filter((x) => x.length >= 3 && !SIMILAR_STOP_WORDS.has(x));
    if (!words.length) {
      box.style.display = 'none';
      box.innerHTML = '';
      return;
    }
    const selectedSubjectId = $('newQuestionSubject')?.value || '';
    const candidates = selectedSubjectId
      ? S.questions.filter((item) => item.subjectId === selectedSubjectId)
      : S.questions;

    const tokenMatches = (tokens, w, weight) =>
      tokens.some(
        (t) =>
          t === w ||
          (w.length >= 4 && t.startsWith(w)) ||
          (t.length >= 4 && w.startsWith(t)) ||
          (w.length >= 6 && t.length >= 6 && t.startsWith(w.slice(0, -1)))
      )
        ? weight
        : 0;

    const results = candidates
      .map((item) => {
        const titleTokens = normalize(item.title).split(/[^a-z0-9]+/).filter(Boolean);
        const bodyTokens = normalize(item.body).split(/[^a-z0-9]+/).filter(Boolean);
        return {
          item,
          score: words.reduce((acc, w) => acc + tokenMatches(titleTokens, w, 3) + tokenMatches(bodyTokens, w, 1), 0),
        };
      })
      .filter((x) => x.score >= 2)
      .sort((a, b) => b.score - a.score)
      .slice(0, 6);

    box.style.display = 'block';
    box.innerHTML = results.length
      ? `<div class="catalog-badge">Podobné otázky už existujú — otvor ich:</div>` +
        results
          .map(
            ({ item }) =>
              `<button type="button" data-act="question:${esc(item.id)}"><strong>${esc(item.title)}</strong><small>${esc(
                getSubject(item.subjectId)?.title || 'Predmet'
              )} · ${item.solved ? 'Vyriešené' : 'Otvorené'}</small></button>`
          )
          .join('')
      : '<div class="catalog-badge">Zatiaľ sme nenašli podobnú otázku v tomto predmete. Môžeš vytvoriť novú.</div>';
  }

  function question() {
    const q = getQuestion(S.questionId);
    if (!q) return empty('Otázka sa nenašla.');
    const isOwner = S.user && q.authorId === S.user.id;
    return `
      <div class="eyebrow">${esc(getSubject(q.subjectId)?.title || 'Predmet')}</div>
      <h1 class="title">${esc(q.title)}</h1>
      <div class="line">
        <span class="badge ${q.solved ? 'done' : 'muted'}">${q.solved ? 'Vyriešené' : 'Otvorené'}</span>
        <span class="meta">${esc(q.author)} · ${formatDate(q.createdAt)}</span>
      </div>
      <article class="card" style="margin-top:22px">
        <p style="font-size:15px;color:var(--ink);white-space:pre-wrap;overflow-wrap:anywhere">${esc(q.body)}</p>
        ${isOwner && !q.solved ? `<div class="actions">${action('✓ Označiť ako vyriešené', `solve:${q.id}`, 'secondary small')}</div>` : ''}
        ${isOwner && q.solved ? `<div class="actions">${action('Znovu otvoriť otázku', `reopen:${q.id}`, 'secondary small')}</div>` : ''}
      </article>
      <h2 class="section">Odpovede (${countAnswered(q)})</h2>
      <div class="card">
        ${
          countAnswered(q)
            ? q.answers
                .map(
                  (a) =>
                    `<div class="answer"><div class="who">${esc(a.author)} <span class="meta">· ${formatDate(a.createdAt)}</span></div><p>${esc(
                      a.body
                    )}</p></div>`
                )
                .join('')
            : empty('Zatiaľ nikto neodpovedal.')
        }
      </div>
      ${
        S.isGuest
          ? `<div class="note"><strong>Chceš odpovedať na túto otázku?</strong><p>Odpovedanie je dostupné pre zaregistrovaných študentov.</p>${action(
              'Registrovať sa / Prihlásiť sa',
              'go-auth',
              'small'
            )}</div>`
          : `<form class="card" id="answerForm">
               <h3>Pridať odpoveď</h3>
               <label class="field">
                 <span>Tvoja odpoveď *</span>
                 <textarea name="body" maxlength="4000" required placeholder="Napíš pomocnú odpoveď…"></textarea>
               </label>
               <button class="btn" type="submit">Odoslať odpoveď</button>
             </form>`
      }
      <div class="actions">
        ${action('← Všetky otázky', 'nav:questions', 'ghost')}
        ${action('Otvoriť predmet', `subject:${q.subjectId}`, 'secondary small')}
      </div>
    `;
  }

  // ==================== TIMETABLE PARSERS (preserved from v11) ====================

  function unfold(l) {
    return String(l || '')
      .replace(/\\n/gi, ' ')
      .replace(/\\,/g, ',')
      .replace(/\\;/g, ';')
      .replace(/\\\\/g, '\\');
  }
  function canonicalCourseTitle(value) {
    return normalize(
      String(value || '')
        .replace(/[\uFFFD\u0000-\u001F]/g, ' ')
        .replace(/\([^)]{1,35}\)\s*$/, '')
        .replace(/[\s\-–—_:;,.()]+/g, ' ')
        .trim()
    ).replace(/[^a-z0-9]+/g, '');
  }
  function isReadableScheduleText(text) {
    const str = String(text || '');
    if (!str.trim()) return false;
    const bad = (str.match(/[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F]/g) || []).length;
    const letters = (str.match(/[A-Za-zÀ-ž]/g) || []).length;
    return letters >= 4 && bad <= Math.max(1, Math.floor(str.length * 0.015));
  }
  function parseICS(raw) {
    const source = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const lines = source.split('\n');
    const unfolded = [];
    for (const line of lines) {
      if (/^[ \t]/.test(line) && unfolded.length) unfolded[unfolded.length - 1] += line.slice(1);
      else unfolded.push(line);
    }
    let inEvent = false;
    const vals = [];
    let title = '';
    for (const line of unfolded) {
      const text = line.trim();
      if (/^BEGIN:VEVENT$/i.test(text)) {
        inEvent = true;
        title = '';
        continue;
      }
      if (/^END:VEVENT$/i.test(text)) {
        if (title) vals.push(unfold(title).trim());
        inEvent = false;
        continue;
      }
      if (inEvent && /^SUMMARY(?:;[^:]*)?:/i.test(text)) title = text.slice(text.indexOf(':') + 1);
    }
    if (!vals.length) throw Error('ICS neobsahuje udalosti s názvom predmetu (SUMMARY).');
    return [...new Map(vals.filter((x) => x.length > 2 && x.length < 180).map((x) => [canonicalCourseTitle(x), x])).values()].slice(0, 100);
  }
  function timetableCandidates(text) {
    const items = [];
    const used = new Set();
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    for (const row of lines) {
      let line = row.trim().replace(/\s{2,}/g, ' ').replace(/^[-•*]\s*/, '');
      if (!line || line.length < 3) continue;
      const separator = line.includes(';') ? ';' : line.includes('\t') ? '\t' : null;
      if (separator) line = line.split(separator)[0].replace(/^['"]|['"]$/g, '').trim();
      if (/^(?:predmet|subject|course|nazov|názov|deň|den|day|čas|cas|time|dátum|datum|miestnosť|room|učiteľ|učitel|rozvrh)$/i.test(line)) continue;
      line = line.replace(/^\s*(?:\d{1,2}[.:]\d{2}\s*[-–]\s*\d{1,2}[.:]\d{2})\s*[-–|:]?\s*/, '').trim();
      line = line.replace(/^(?:pondelok|utorok|streda|štvrtok|piatok|sobota|nedeľa)\s*[:|–-]\s*/i, '').trim();
      if (!line || line.length > 160 || !isReadableScheduleText(line) || /^[\d\W]+$/u.test(line)) continue;
      if (/^(?:strana|page|rozvrh|akademick|týždeň|tyzden|semester|univerzita)\b/i.test(line)) continue;
      const exact = S.subjects.find((x) => canonicalCourseTitle(x.title) === canonicalCourseTitle(line));
      const title = exact?.title || line;
      const key = canonicalCourseTitle(title);
      if (key.length >= 3 && !used.has(key)) {
        items.push(title);
        used.add(key);
      }
    }
    return items.slice(0, 120);
  }
  async function fileBytes(file) {
    if (typeof file.arrayBuffer === 'function') {
      try {
        return new Uint8Array(await file.arrayBuffer());
      } catch {}
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result));
      reader.onerror = () => reject(Error('Súbor sa nepodarilo načítať.'));
      reader.readAsArrayBuffer(file);
    });
  }
  async function readDOCX(file) {
    if (!window.JSZip) throw Error('Knižnica JSZip nie je načítaná.');
    const archive = await window.JSZip.loadAsync(await fileBytes(file));
    const xml = archive.file('word/document.xml');
    if (!xml) throw Error('Dokument neobsahuje text Word.');
    const doc = new DOMParser().parseFromString(await xml.async('string'), 'text/xml');
    const paragraphs = [...doc.getElementsByTagName('w:p')];
    return paragraphs.map((p) => [...p.getElementsByTagName('w:t')].map((t) => t.textContent).join('')).filter(Boolean).join('\n');
  }
  function decodeASCII85(buf) {
    const text = new TextDecoder('latin1').decode(buf);
    const out = [];
    let group = [];
    for (const ch of text.replace(/^<~/, '').replace(/~>[\s\S]*$/, '').replace(/\s+/g, '')) {
      if (ch === 'z' && !group.length) {
        out.push(0, 0, 0, 0);
        continue;
      }
      const n = ch.charCodeAt(0) - 33;
      if (n < 0 || n > 84) continue;
      group.push(n);
      if (group.length === 5) {
        const v = group.reduce((a, b) => a * 85 + b, 0);
        out.push((v / 16777216) >>> 0 & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
        group = [];
      }
    }
    if (group.length > 1) {
      const needed = group.length;
      while (group.length < 5) group.push(84);
      const v = group.reduce((a, b) => a * 85 + b, 0);
      for (let i = 0; i < needed - 1; i++) out.push((v >>> ((3 - i) * 8)) & 255);
    }
    return new Uint8Array(out);
  }
  function pdfHexToUnicode(hex) {
    try {
      let h = hex.replace(/\s/g, '');
      if (h.length % 4) h = h.padStart(Math.ceil(h.length / 4) * 4, '0');
      const bytes = Uint8Array.from(h.match(/.{2}/g).map((x) => parseInt(x, 16)));
      return new TextDecoder('utf-16be', { fatal: false }).decode(bytes);
    } catch {
      return '';
    }
  }
  function readPdfCMappings(chunks) {
    const maps = [];
    for (const chunk of chunks) {
      if (!/begincmap|beginbfchar|beginbfrange/.test(chunk)) continue;
      const cmap = new Map();
      for (const [, body] of chunk.matchAll(/\d+\s+beginbfchar([\s\S]*?)endbfchar/g)) {
        for (const [, from, to] of body.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
          cmap.set(from.toUpperCase(), pdfHexToUnicode(to));
        }
      }
      for (const [, body] of chunk.matchAll(/\d+\s+beginbfrange([\s\S]*?)endbfrange/g)) {
        for (const line of body.split(/[\r\n]+/)) {
          const a = line.match(/<([\da-fA-F]+)>\s*<([\da-fA-F]+)>\s*<([\da-fA-F]+)>/);
          if (a) {
            const lo = parseInt(a[1], 16), hi = parseInt(a[2], 16), start = parseInt(a[3], 16), len = a[1].length;
            for (let n = lo; n <= hi && n < lo + 1000; n++) {
              cmap.set(n.toString(16).toUpperCase().padStart(len, '0'), pdfHexToUnicode((start + n - lo).toString(16).padStart(a[3].length, '0')));
            }
          }
          const array = line.match(/<([\da-fA-F]+)>\s*<([\da-fA-F]+)>\s*\[([^\]]+)\]/);
          if (array) {
            const lo = parseInt(array[1], 16), hi = parseInt(array[2], 16), len = array[1].length;
            const vals = [...array[3].matchAll(/<([\da-fA-F]+)>/g)].map((m) => pdfHexToUnicode(m[1]));
            for (let n = lo; n <= hi && n - lo < vals.length; n++) {
              cmap.set(n.toString(16).toUpperCase().padStart(len, '0'), vals[n - lo]);
            }
          }
        }
      }
      if (cmap.size) maps.push(cmap);
    }
    return maps;
  }
  function decodePdfGlyphSequence(hex, maps) {
    let best = '';
    for (const cmap of maps) {
      const lens = [...new Set([...cmap.keys()].map((k) => k.length))].sort((a, b) => b - a);
      let text = '', hits = 0;
      for (let i = 0; i < hex.length;) {
        let hit = false;
        for (const n of lens) {
          const k = hex.slice(i, i + n).toUpperCase();
          if (cmap.has(k)) {
            text += cmap.get(k);
            i += n;
            hits++;
            hit = true;
            break;
          }
        }
        if (!hit) {
          i += 2;
          text += '\uFFFD';
        }
      }
      if (hits && (!best || text.replace(/\uFFFD/g, '').length > best.replace(/\uFFFD/g, '').length)) best = text;
    }
    return best;
  }
  async function readPDF(file) {
    const bytes = await fileBytes(file);
    const latin = new TextDecoder('latin1').decode(bytes);
    const chunks = [];
    const rx = /stream\r?\n/g;
    let m;
    while ((m = rx.exec(latin)) !== null) {
      const end = latin.indexOf('endstream', rx.lastIndex);
      if (end < 0) break;
      let slice = bytes.slice(rx.lastIndex, end);
      while (slice.length && (slice[slice.length - 1] === 10 || slice[slice.length - 1] === 13)) slice = slice.slice(0, -1);
      const dict = latin.slice(Math.max(0, m.index - 300), m.index);
      const isFlate = /\/FlateDecode/.test(dict);
      try {
        if (/\/ASCII85Decode/.test(dict)) slice = decodeASCII85(slice);
        if (isFlate) {
          if (typeof DecompressionStream === 'undefined') continue;
          const stream = new Blob([slice]).stream().pipeThrough(new DecompressionStream('deflate'));
          slice = new Uint8Array(await new Response(stream).arrayBuffer());
        }
        chunks.push(new TextDecoder('latin1').decode(slice));
      } catch {}
      rx.lastIndex = end + 9;
    }
    const cmaps = readPdfCMappings(chunks);
    const pieces = [];
    for (const chunk of chunks) {
      const textObjects = chunk.match(/BT[\s\S]*?ET/g) || [];
      for (const ob of textObjects) {
        const seq = ob.match(/\((?:\\.|[^\\)])*\)\s*Tj|\[(?:[^\]]+)\]\s*TJ|<[0-9A-Fa-f]+>\s*Tj/g) || [];
        for (const item of seq) {
          const matches = [...item.matchAll(/\(((?:\\.|[^\\)])*)\)/g)];
          if (matches.length) pieces.push(matches.map((x) => x[1].replace(/\\([nrt()\\])/g, (_, a) => (a === 'n' || a === 'r' || a === 't' ? ' ' : a))).join(' '));
          const hexes = [...item.matchAll(/<([0-9A-Fa-f]+)>/g)];
          if (hexes.length && cmaps.length) {
            const result = hexes.map((mx) => decodePdfGlyphSequence(mx[1], cmaps)).filter(Boolean).join('');
            if (result) pieces.push(result);
          }
        }
      }
    }
    return pieces.join('\n');
  }
  async function readScheduleText(file) {
    const bytes = await fileBytes(file);
    const bom = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
    const tryEnc = bom ? [bom] : ['utf-8', 'windows-1250', 'iso-8859-2', 'windows-1252'];
    const choices = [];
    for (const enc of tryEnc) {
      try {
        const str = new TextDecoder(enc, { fatal: enc === 'utf-8' }).decode(bytes).replace(/^\uFEFF/, '');
        const replacement = (str.match(/\uFFFD/g) || []).length;
        const weird = (str.match(/[\u0000-\u0008\u000e-\u001f]/g) || []).length;
        choices.push({ str, score: replacement * 100 + weird * 10 });
      } catch {}
    }
    choices.sort((a, b) => a.score - b.score);
    if (!choices.length) throw Error('Textové kódovanie sa nepodarilo rozpoznať.');
    return choices[0].str;
  }
  async function parseTimetable(file) {
    const name = file.name.toLowerCase();
    if (file.size > 8e6) throw Error('Súbor je príliš veľký (max. 8 MB).');
    if (name.endsWith('.ics')) return parseICS(await readScheduleText(file));
    if (name.endsWith('.doc')) throw Error('Starý formát DOC najprv ulož ako DOCX.');
    let text;
    if (name.endsWith('.docx')) text = await readDOCX(file);
    else if (name.endsWith('.pdf')) {
      text = await readPDF(file);
      if (!isReadableScheduleText(text)) {
        throw Error('PDF nemá čitateľnú textovú vrstvu. Skús skopírovať text z PDF do poľa nižšie.');
      }
    } else if (name.endsWith('.txt') || name.endsWith('.csv')) text = await readScheduleText(file);
    else throw Error('Podporované formáty: ICS, DOCX, PDF, TXT, CSV.');
    const result = timetableCandidates(text);
    if (!result.length) throw Error('V tomto súbore sa nenašli názvy predmetov. Skontroluj obsah súboru.');
    return result;
  }

  function schedule() {
    if (!requireRegistered('Import rozvrhu')) return '';
    return `
      <div class="eyebrow">Môj rozvrh</div>
      <h1 class="title">Import rozvrhu</h1>
      <p class="sub">Nahraj rozvrh vo formáte ICS, DOCX, PDF, TXT alebo CSV. Skontroluj rozpoznané názvy predmetov pred uložením.</p>
      <div class="drop">
        <strong>Vybrať súbor rozvrhu</strong>
        <p class="sub">ICS, Word (.docx), PDF s textom, TXT, CSV.</p>
        <input type="file" id="icsFile" accept=".ics,.docx,.pdf,.txt,.csv,text/calendar,text/plain,text/csv,application/pdf">
        ${S.importNotice ? `<div class="note" role="status" style="margin-top:14px;white-space:pre-wrap">${esc(S.importNotice)}</div>` : ''}
      </div>
      <form id="pasteScheduleForm" class="card">
        <h3>Vložiť text rozvrhu</h3>
        <p class="sub">Ak sa PDF nedá načítať, skopíruj názvy predmetov z dokumentu a vlož ich sem (jeden na riadok).</p>
        <textarea name="scheduleText" placeholder="Matematika I&#10;Programovanie"></textarea>
        <button class="btn secondary" type="submit" style="margin-top:10px">Rozpoznať predmety z textu</button>
      </form>
      ${
        S.ics.length
          ? `<h2 class="section">Rozpoznané možné predmety (${S.ics.length})</h2>
             <div class="actions">
               ${action('Vybrať všetky', 'ics-check:all', 'secondary small')}
               ${action('Zrušiť výber', 'ics-check:none', 'secondary small')}
             </div>
             <form id="icsForm">
               ${S.ics
                 .map(
                   (v, i) =>
                     `<div class="ics-row"><input type="checkbox" name="check-${i}" checked><input name="title-${i}" type="text" value="${esc(
                       v
                     )}" maxlength="130"></div>`
                 )
                 .join('')}
               <button class="btn" type="submit">Pridať vybrané predmety</button>
             </form>`
          : ''
      }
      <h2 class="section">Moje aktuálne predmety</h2>
      ${S.subjects.filter(mine).map(cardSubject).join('') || empty('Zatiaľ nemáš pridané predmety.')}
      <div class="actions">
        ${action('+ Pridať ručne', 'nav:newsubject')}
        ${action('← Predmety', 'nav:subjects', 'ghost')}
      </div>
    `;
  }

  // ==================== MENTORING & CHAT ====================

  function mentorsPage() {
    let list = S.profiles.filter((p) => p.isMentor && p.id !== S.user?.id);
    const filter = S.mentorSubject || 'all';
    if (filter !== 'all') list = list.filter((p) => p.subjectIds.includes(filter));

    const filterOptions = S.subjects.filter(
      (s) => !s.catalog || S.profiles.some((p) => p.isMentor && p.subjectIds.includes(s.id))
    );

    return `
      <div class="eyebrow">Individuálna pomoc</div>
      <h1 class="title">Nájdi mentora</h1>
      <p class="sub">Vyber si predmet, nájdi študenta, ktorý s ním vie pomôcť, a pošli mu žiadosť. Súkromný chat sa otvorí až po prijatí.</p>
      <div class="actions">
        ${action('Môj profil mentora', 'nav:mentorprofile')}
        ${action('Moje žiadosti', 'nav:requests')}
      </div>
      <label class="field">
        <span>Filtrovať podľa predmetu</span>
        <select id="mentorSubjectFilter">
          <option value="all">Všetky predmety</option>
          ${filterOptions
            .map((s) => `<option value="${esc(s.id)}" ${filter === s.id ? 'selected' : ''}>${esc(s.title)}</option>`)
            .join('')}
        </select>
      </label>
      ${
        list
          .map(
            (p) => `
            <div class="card">
              <div class="between"><h3>${esc(p.name)}</h3><span class="badge">Mentor</span></div>
              <p>${esc(yearLabel(p.year))} · ${esc(p.languages)} · ${esc(p.faculty)}</p>
              <p>${esc(p.bio || 'Pomoc pri štúdiu.')}</p>
              <div class="line">
                ${p.subjectIds
                  .map((sid) => `<span class="chip">${esc(getSubject(sid)?.title || 'Predmet')}</span>`)
                  .join('')}
              </div>
              <div class="actions">${action('Požiadať o pomoc', `mentor:${p.id}`)}</div>
            </div>`
          )
          .join('') || empty('Zatiaľ tu nie je dostupný mentor pre tento predmet.')
      }
      <p class="footer">Komunita študentov ScanIn.</p>
    `;
  }

  function mentorDetail() {
    if (!requireRegistered('Žiadosť o pomoc mentorovi')) return '';
    const p = profileById(S.mentorId);
    if (!p || !p.isMentor) return empty('Mentor sa nenašiel.');
    return `
      <div class="eyebrow">Mentori</div>
      <h1 class="title">${esc(p.name)}</h1>
      <p class="sub">${esc(yearLabel(p.year))} · ${esc(p.languages)} · ${esc(p.bio || 'Študentská pomoc')}</p>
      <form id="requestForm" class="card">
        <h3>Požiadať o pomoc</h3>
        <label class="field">
          <span>Predmet *</span>
          <select name="subjectId" required>
            ${p.subjectIds
              .map((sid) => `<option value="${esc(sid)}">${esc(getSubject(sid)?.title || sid)}</option>`)
              .join('')}
          </select>
        </label>
        <label class="field">
          <span>S čím potrebuješ pomôcť? *</span>
          <textarea name="description" required maxlength="1500" placeholder="Opíš svoju otázku"></textarea>
        </label>
        <button class="btn" type="submit">Odoslať žiadosť</button>
      </form>
      ${action('← Mentori', 'nav:mentors', 'ghost')}
    `;
  }

  function mentorProfile() {
    if (!requireRegistered('Profil mentora')) return '';
    const p = S.user;
    const myProfile = profileById(p.id);
    if (!Array.isArray(S.mentorEdit) || S.mentorEditOwner !== p.id) {
      S.mentorEdit = [...(myProfile?.subjectIds || [])];
      S.mentorEditOwner = p.id;
    }
    return `
      <div class="eyebrow">Profil</div>
      <h1 class="title">Môj profil mentora</h1>
      <p class="sub">Nastav si predmety, v ktorých vieš pomôcť ostatným študentom.</p>
      <form id="mentorProfileForm" class="card">
        <label class="field">
          <span>Rok štúdia</span>
          <select name="year">
            ${YEAR_OPTIONS.map((n) => `<option value="${n}" ${p.year === n ? 'selected' : ''}>${YEAR_LABELS[n]}</option>`).join('')}
          </select>
        </label>
        <label class="field"><span>Jazyky</span><input name="languages" maxlength="90" value="${esc(p.languages)}"></label>
        <label class="field"><span>O mne</span><textarea name="bio" maxlength="600">${esc(p.bio)}</textarea></label>
        <label class="ics-row"><input type="checkbox" name="isMentor" ${p.isMentor ? 'checked' : ''}><strong>Chcem byť mentorom</strong></label>
        <label class="field">
          <span>Fakulta</span>
          <select name="faculty">
            ${['FEI', 'FBERG', 'SvF'].map((f) => `<option ${p.faculty === f ? 'selected' : ''}>${f}</option>`).join('')}
          </select>
        </label>
        <h3>Predmety, s ktorými pomôžem</h3>
        <p class="meta">Začni písať názov predmetu a vyber z ponuky.</p>
        <input id="mentorCourseSearch" placeholder="Hľadať predmet..." autocomplete="off">
        <div id="mentorCourseOptions" class="autocomplete"></div>
        <div id="mentorPickedSubjects" class="line" style="margin:12px 0">
          ${S.mentorEdit
            .map((sid) => `<button type="button" class="chip" data-act="mentor-unpick:${esc(sid)}">${esc(getSubject(sid)?.title || sid)} ×</button>`)
            .join('')}
        </div>
        <button class="btn" type="submit">Uložiť profil</button>
      </form>
      ${action('← Mentori', 'nav:mentors', 'ghost')}
    `;
  }

  function requestsPage() {
    if (!requireRegistered('Žiadosti o pomoc')) return '';
    const rows = S.requests.filter(party);
    return `
      <div class="eyebrow">Individuálna pomoc</div>
      <h1 class="title">Žiadosti o pomoc</h1>
      <p class="sub">Mentor si prečíta žiadosť a rozhodne sa, či otvorí súkromný chat.</p>
      ${
        rows
          .map((r) => {
            const isMentor = r.mentorId === S.user.id;
            const other = buddy(r);
            return `
              <article class="card">
                <div class="between">
                  <h3>${esc(getSubject(r.subjectId)?.title || 'Predmet')}</h3>
                  <span class="badge ${accepted(r) ? 'done' : 'muted'}">${esc(r.status)}</span>
                </div>
                <p>${isMentor ? 'Žiada: ' : 'Mentor: '}${esc(other?.name || 'Študent')}</p>
                ${
                  r.status === 'Čaká na prijatie'
                    ? `<details class="request-details">
                         <summary>Zobraziť pôvodnú správu</summary>
                         <div class="request-body">
                           <strong>${esc(profileById(r.studentId)?.name || 'Študent')}</strong>
                           <p>${esc(r.requestDeleted ? 'Správa bola odstránená' : r.description || 'Bez správy')}</p>
                           ${
                             r.studentId === S.user.id && !r.requestDeleted
                               ? `<div class="actions">${action('Upraviť', `edit-request:${r.id}`, 'ghost small')}${action(
                                   'Odstrániť',
                                   `delete-request:${r.id}`,
                                   'ghost small'
                                 )}</div>`
                               : ''
                           }
                         </div>
                       </details>`
                    : ''
                }
                <div class="meta">${formatDate(r.createdAt)}</div>
                <div class="actions">
                  ${
                    r.status === 'Čaká na prijatie' && isMentor
                      ? `${action('Prijať', `decide:${r.id}:accept`, '')}${action('Odmietnuť', `decide:${r.id}:reject`, 'danger small')}`
                      : ''
                  }
                  ${accepted(r) ? action('Otvoriť chat', `chat:${r.id}`) : ''}
                </div>
              </article>
            `;
          })
          .join('') || empty('Zatiaľ nemáš žiadne žiadosti.')
      }
      <div class="actions">${action('Nájsť mentora', 'nav:mentors', 'secondary')}</div>
    `;
  }

  function messagesPage() {
    if (!requireRegistered('Súkromné správy')) return '';
    const rows = S.requests.filter((r) => party(r) && accepted(r));
    const pendingCount = S.requests.filter((r) => r.mentorId === S.user.id && r.status === 'Čaká na prijatie').length;
    return `
      <div class="eyebrow">Súkromná komunikácia</div>
      <h1 class="title">Správy</h1>
      <p class="sub">${pendingCount ? `Máš ${pendingCount} nových žiadostí.` : 'Všetky prijaté konverzácie na jednom mieste.'}</p>
      <div class="actions">
        ${action('Konverzácie', 'nav:messages', '')}
        ${action('Žiadosti o pomoc', 'nav:requests')}
        ${action('Stretnutia', 'nav:meetings', 'secondary')}
      </div>
      ${
        rows
          .map((r) => {
            const last = S.messages.filter((m) => m.requestId === r.id).slice(-1)[0];
            const unread =
              last &&
              last.senderId !== S.user.id &&
              (!S.readAt[`${S.user.id}:${r.id}`] || last.createdAt > S.readAt[`${S.user.id}:${r.id}`]);
            return `
              <article class="card click" tabindex="0" role="button" data-act="chat:${esc(r.id)}">
                <h3>${esc(buddy(r)?.name || 'Študent')} · ${esc(getSubject(r.subjectId)?.title || 'Predmet')}</h3>
                <p>${esc(last?.body || 'Konverzácia je pripravená.')}</p>
                ${unread ? '<span class="badge">● Nová správa</span>' : '<span class="pill">Otvoriť chat</span>'}
              </article>
            `;
          })
          .join('') || empty('Nemáš prijaté žiadosti. Súkromný chat bude dostupný až po prijatí mentorom.')
      }
    `;
  }

  function attachmentHtml(m) {
    const a = m.attachment;
    if (
      !a ||
      typeof a !== 'object' ||
      typeof a.data !== 'string' ||
      a.data.length > 1450000 ||
      !/^data:(image\/(png|jpeg|webp)|application\/pdf);base64,[A-Za-z0-9+/=]+$/.test(a.data)
    ) {
      return '';
    }
    return `
      <div class="line" style="margin-top:9px">
        <a class="chip" href="${a.data}" download="${esc(a.name || 'priloha')}">${esc(a.name || 'Príloha')}</a>
      </div>
      ${a.data.startsWith('data:image/') ? `<img alt="Priložený obrázok" src="${a.data}" style="max-width:100%;max-height:220px;border-radius:12px;margin-top:8px">` : ''}
    `;
  }

  function chatThreadHtml(r) {
    const msgs = S.messages.filter((m) => m.requestId === r.id);
    return `
          <div class="chat-row ${r.studentId === S.user.id ? 'mine' : ''}">
            <div class="chat-bubble">
              <div class="chat-person">${esc(profileById(r.studentId)?.name || 'Študent')} · ${new Date(
      r.createdAt
    ).toLocaleTimeString('sk-SK', { hour: '2-digit', minute: '2-digit' })}</div>
              ${
                r.requestDeleted
                  ? '<p class="deleted-msg">Správa bola odstránená</p>'
                  : `<p>${esc(r.description)}</p>${
                      r.studentId === S.user.id
                        ? `<div class="chat-tools">${action('Upraviť', `edit-request:${r.id}`, 'ghost small')}${action(
                            'Odstrániť',
                            `delete-request:${r.id}`,
                            'ghost small'
                          )}</div>`
                        : ''
                    }`
              }
            </div>
          </div>
          ${
            msgs.length
              ? msgs
                  .map(
                    (m) => `
              <div class="chat-row ${m.senderId === S.user.id ? 'mine' : ''}">
                <div class="chat-bubble">
                  <div class="chat-person">${esc(profileById(m.senderId)?.name || 'Študent')} · ${new Date(
                      m.createdAt
                    ).toLocaleTimeString('sk-SK', { hour: '2-digit', minute: '2-digit' })}${m.editedAt ? ' · upravené' : ''}</div>
                  ${
                    m.deleted
                      ? '<p class="deleted-msg">Správa bola odstránená</p>'
                      : `<p>${esc(m.body)}</p>${attachmentHtml(m)}${
                          m.senderId === S.user.id
                            ? `<div class="chat-tools">${action('Upraviť', `edit-message:${m.id}`, 'ghost small')}${action(
                                'Odstrániť',
                                `delete-message:${m.id}`,
                                'ghost small'
                              )}</div>`
                            : ''
                        }`
                  }
                </div>
              </div>`
                  )
                  .join('')
              : !r.description || r.requestDeleted
                ? empty('Zatiaľ tu nie sú správy.')
                : ''
          }
    `;
  }

  function chatMeetingsHtml(r) {
    const meets = S.meetings.filter((m) => m.requestId === r.id);
    return meets
      .map(
        (m) => `
            <div class="sample">
              <strong>${esc(m.place)}</strong> · ${esc(m.startsAt.replace('T', ' '))}<br>
              Navrhol(a): ${esc(profileById(m.proposerId)?.name || 'Študent')} · ${esc(m.status)}
              ${
                m.status === 'Navrhnuté' && m.proposerId !== S.user.id
                  ? `<div class="actions">${action('Prijať', `meeting:${m.id}:accept`, 'small')}${action(
                      'Odmietnuť',
                      `meeting:${m.id}:reject`,
                      'danger small'
                    )}</div>`
                  : ''
              }
            </div>`
      )
      .join('');
  }

  function chatPage() {
    if (!requireRegistered('Súkromný chat')) return '';
    const r = requestById(S.requestId);
    if (!r || !accepted(r) || !party(r)) {
      return `<div class="note">Na túto konverzáciu nemáš prístup.</div>${action('← Správy', 'nav:messages')}`;
    }
    return `
      <div class="eyebrow">Súkromný chat</div>
      <h1 class="title">${esc(buddy(r)?.name || 'Študent')}</h1>
      <p class="sub">${esc(getSubject(r.subjectId)?.title || 'Predmet')} · individuálna pomoc</p>
      <div class="card">
        <div class="chat-thread">
          ${chatThreadHtml(r)}
        </div>
        <form id="messageForm" class="chat-composer">
          <label class="field"><span>Napísať správu</span><textarea name="body" maxlength="4000" placeholder="Napíš správu..."></textarea></label>
          <label class="field"><span>Príloha (obrázok alebo PDF, max. 1 MB)</span><input type="file" name="attachment" accept="image/png,image/jpeg,image/webp,application/pdf"></label>
          <button class="btn" type="submit">Odoslať správu</button>
        </form>
      </div>
      <div class="card">
        <h3>Stretnutie na univerzite?</h3>
        <p>Dohodnite si dobrovoľné stretnutie na verejnom mieste.</p>
        <div class="chat-meetings">${chatMeetingsHtml(r)}</div>
        <form id="meetingForm">
          <label class="field"><span>Dátum a čas *</span><input type="datetime-local" name="startsAt" required></label>
          <label class="field"><span>Miesto *</span><input name="place" maxlength="140" required placeholder="Napr. knižnica TUKE"></label>
          <button class="btn" type="submit">Navrhnúť stretnutie</button>
        </form>
      </div>
      ${action('← Správy', 'nav:messages', 'ghost')}
    `;
  }

  function meetingsPage() {
    if (!requireRegistered('Stretnutia')) return '';
    return `
      <div class="eyebrow">Osobná pomoc</div>
      <h1 class="title">Stretnutia</h1>
      <p class="sub">Potvrď alebo odmietni návrhy stretnutí.</p>
      ${
        S.meetings
          .map((mt) => {
            const r = requestById(mt.requestId);
            const inbox = mt.proposerId !== S.user.id;
            return `
              <article class="card">
                <h3>${esc(buddy(r)?.name || 'Študent')}</h3>
                <p>${esc(mt.place)} · ${esc(mt.startsAt.replace('T', ' '))}</p>
                <span class="badge">${esc(mt.status)}</span>
                ${
                  inbox && mt.status === 'Navrhnuté'
                    ? `<div class="actions">${action('Potvrdiť', `meeting:${mt.id}:accept`)}${action('Odmietnuť', `meeting:${mt.id}:reject`, 'danger small')}</div>`
                    : ''
                }
                <div class="actions">${action('Otvoriť chat', `chat:${r.id}`, 'secondary small')}</div>
              </article>
            `;
          })
          .join('') || empty('Zatiaľ nie sú naplánované stretnutia.')
      }
    `;
  }

  function settings() {
    return `
      <div class="eyebrow">Nastavenia</div>
      <h1 class="title">Účet a nastavenia</h1>
      <div class="card">
        <h3>Vzhľad aplikácie</h3>
        <p>Vyber si svetlý alebo tmavý režim. Voľba sa uloží v tomto prehliadači.</p>
        <div class="actions">
          ${action(activeTheme === 'light' ? '✓ Svetlá téma' : 'Svetlá téma', 'settheme:light', 'secondary')}
          ${action(activeTheme === 'dark' ? '✓ Tmavá téma' : 'Tmavá téma', 'settheme:dark', 'secondary')}
        </div>
      </div>

      ${
        S.isGuest
          ? `<div class="note">
               <strong>Si v obmedzenom režime hosťa</strong>
               <p>Pre úpravu profilu, pridávanie predmetov a písanie správ si vytvor účet alebo sa prihlás.</p>
               ${action('Registrovať sa / Prihlásiť sa', 'go-auth', '')}
             </div>`
          : `<div class="card">
               <div class="between">
                 <h3>Môj účet</h3>
                 ${S.user.emailVerified ? '<span class="badge done">✓ Overený študent TUKE</span>' : ''}
               </div>
               <p>Prihlásený ako <strong>${esc(S.user.email || S.user.name)}</strong></p>
               <form id="profileForm">
                 <label class="field"><span>Zobrazované meno</span><input name="name" required minlength="2" maxlength="60" value="${esc(S.user.name)}"></label>
                 <label class="field">
                   <span>Fakulta</span>
                   <select name="faculty">
                     ${['FEI', 'FBERG', 'SvF'].map((f) => `<option ${S.user.faculty === f ? 'selected' : ''}>${f}</option>`).join('')}
                   </select>
                 </label>
                 <div class="actions">
                   <button class="btn" type="submit">Uložiť zmeny</button>
                   ${action('Odhlásiť sa', 'logout', 'danger')}
                 </div>
               </form>
             </div>
             <div class="card">
               <h3>Vymazanie účtu</h3>
               <p>Trvalo odstráni tvoj účet, profil, otázky, žiadosti a správy z aplikácie. Po vymazaní sa môžeš kedykoľvek znova zaregistrovať.</p>
               <div class="actions">
                 ${action('Vymazať účet', 'delete-account', 'danger')}
               </div>
             </div>`
      }

      <div class="card">
        <h3>QR vstup</h3>
        <p>Zobraz QR kód pre rýchly vstup ostatných študentov.</p>
        ${action('Otvoriť QR kód', 'nav:qr', 'secondary')}
      </div>
    `;
  }

  function shell(body) {
    const v = S.view;
    const active = ['subject', 'newsubject', 'schedule'].includes(v)
      ? 'subjects'
      : ['question', 'newquestion', 'questions'].includes(v)
        ? 'questions'
        : v;
    const u = unreadFor();
    const totalAlerts = u.messages + u.pending + u.meetings;
    const entries = [
      ['home', 'D', 'Domov'],
      ['subjects', 'P', 'Predmety'],
      ['mentors', 'M', 'Mentori'],
      ['messages', 'S', 'Správy'],
    ];

    return `
      <div class="shell">
        <aside class="side">
          <div class="logo">ScanIn<small>ŠTUDENTI POMÁHAJÚ ŠTUDENTOM</small></div>
          <nav class="nav">
            ${entries
              .map(
                ([key, ic, name]) =>
                  `<button type="button" data-act="nav:${key}" class="${active === key ? 'active' : ''}"><i>${ic}</i>${name}${
                    key === 'messages' && totalAlerts ? `<b class="nav-count">${totalAlerts}</b>` : ''
                  }</button>`
              )
              .join('')}
            <button type="button" data-act="nav:questions" class="${active === 'questions' ? 'active' : ''}"><i>O</i>Otázky</button>
            <button type="button" data-act="nav:qr" class="${active === 'qr' ? 'active' : ''}"><i>Q</i>QR kód</button>
            <button type="button" data-act="nav:settings" class="${active === 'settings' ? 'active' : ''}"><i>N</i>Nastavenia</button>
          </nav>
          <div class="side-foot">ScanIn MVP · SQLite databáza.</div>
        </aside>
        <main class="content">
          <header class="top">
            <div><span class="logo" style="font-size:23px">ScanIn</span></div>
            <div class="top-actions">
              <button type="button" class="mini-button theme-toggle" data-act="theme">${activeTheme === 'dark' ? 'Svetlá' : 'Tmavá'}</button>
              <button type="button" class="mini-button" data-act="nav:qr">QR</button>
              ${
                S.isGuest
                  ? `<button type="button" class="mini-button" data-act="go-auth">Prihlásiť sa</button>`
                  : `<button type="button" class="mini-button" data-act="nav:requests">Žiadosti ${u.pending ? `(${u.pending})` : ''}</button>
                     <button type="button" class="mini-button" data-act="nav:meetings">Stretnutia ${u.meetings ? `(${u.meetings})` : ''}</button>
                     <button type="button" class="mini-button" data-act="logout">Odhlásiť</button>`
              }
              <button type="button" class="avatar ${active === 'settings' ? 'active' : ''}" data-act="${S.isGuest ? 'go-auth' : 'nav:settings'}" title="${S.isGuest ? 'Prihlásiť sa' : 'Účet a nastavenia'}" aria-label="${S.isGuest ? 'Prihlásiť sa' : 'Otvoriť nastavenia účtu'}">${esc((S.user?.name || 'H').charAt(0).toUpperCase())}</button>
            </div>
          </header>
          <div class="page">
            ${
              S.isGuest && v !== 'qr'
                ? `<div class="guest-banner">
                     <span><strong>Režim hosťa (obmedzený):</strong> môžeš prehliadať predmety a otázky.</span>
                     ${action('Registrovať sa / Prihlásiť sa', 'go-auth', 'small')}
                   </div>`
                : ''
            }
            ${body}
          </div>
        </main>
        <nav class="bottom" aria-label="Hlavná navigácia">
          ${entries
            .map(
              ([key, ic, name]) =>
                `<button type="button" data-act="nav:${key}" class="${active === key ? 'active' : ''}"><span>${ic}</span>${name}</button>`
            )
            .join('')}
          <button type="button" data-act="nav:questions" class="${active === 'questions' ? 'active' : ''}"><span>O</span>Otázky</button>
        </nav>
      </div>
    `;
  }

  function renderGoogleButton() {
    const container = $('googleSignInContainer');
    if (!container || !S.config.googleClientId) return;

    const initGis = () => {
      if (!window.google?.accounts?.id) return;
      window.google.accounts.id.initialize({
        client_id: S.config.googleClientId,
        callback: async (response) => {
          try {
            await api('/api/auth/google', {
              method: 'POST',
              body: JSON.stringify({ credential: response.credential }),
            });
            await loadBootstrap();
            S.authError = '';
            nav('home');
            toast('Úspešne prihlásený cez Google!');
          } catch (err) {
            S.authError = err.message;
            render();
          }
        },
      });
      window.google.accounts.id.renderButton(container, {
        theme: activeTheme === 'dark' ? 'filled_black' : 'outline',
        size: 'large',
        width: 340,
        text: 'continue_with',
      });
    };

    if (window.google?.accounts?.id) {
      initGis();
      return;
    }
    if (!document.getElementById('gis-script')) {
      const script = document.createElement('script');
      script.id = 'gis-script';
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = initGis;
      document.head.appendChild(script);
    }
  }

  function render() {
    if (S.view === 'auth') {
      $('app').innerHTML = authView();
      renderGoogleButton();
      return;
    }
    if (S.view === 'qr' && !S.user && !S.isGuest) {
      $('app').innerHTML = `<div class="auth-wrap"><div class="auth-card" style="max-width:560px">${qrPage()}<div class="actions">${action('← Späť na prihlásenie', 'go-auth', 'secondary')}</div></div></div>`;
      return;
    }

    const v = S.view;
    const html =
      v === 'home'
        ? home()
        : v === 'subjects'
          ? subjects()
          : v === 'subject'
            ? subject()
            : v === 'schedule'
              ? schedule()
              : v === 'newsubject'
                ? newSubject()
                : v === 'questions'
                  ? questionList()
                  : v === 'newquestion'
                    ? newQuestion()
                    : v === 'question'
                      ? question()
                      : v === 'settings'
                        ? settings()
                        : v === 'mentors'
                          ? mentorsPage()
                          : v === 'mentor'
                            ? mentorDetail()
                            : v === 'mentorprofile'
                              ? mentorProfile()
                              : v === 'requests'
                                ? requestsPage()
                                : v === 'messages'
                                  ? messagesPage()
                                  : v === 'chat'
                                    ? chatPage()
                                    : v === 'meetings'
                                      ? meetingsPage()
                                      : v === 'qr'
                                        ? qrPage()
                                        : home();

    $('app').innerHTML = shell(html);
  }

  function applySearch(kind) {
    if (kind === 'subject') {
      const el = $('subjectResults');
      if (el) el.innerHTML = subjectSuggestions();
    } else {
      const qs = S.questions.filter((q) => {
        const matchesQ =
          !S.questionQuery ||
          `${q.title} ${q.body} ${getSubject(q.subjectId)?.title || ''}`
            .toLocaleLowerCase()
            .includes(S.questionQuery.toLocaleLowerCase());
        const matchesFilter =
          S.filter === 'all' || (S.filter === 'open' && !q.solved) || (S.filter === 'solved' && q.solved);
        return matchesQ && matchesFilter;
      });
      const el = $('questionResults');
      if (el) el.innerHTML = qs.map(cardQ).join('') || empty('Žiadne otázky nezodpovedajú vyhľadávaniu.');
    }
  }

  async function doAction(str) {
    const [cmd, ...args] = str.split(':');
    const val = args.join(':');

    if (cmd === 'auth-tab') {
      S.authTab = val === 'login' ? 'login' : 'register';
      S.authError = '';
      S.pendingVerification = null;
      render();
      return;
    }
    if (cmd === 'go-auth') {
      S.authTab = 'register';
      S.authError = '';
      S.pendingVerification = null;
      nav('auth');
      return;
    }
    if (cmd === 'cancel-verify') {
      S.pendingVerification = null;
      S.authError = '';
      render();
      return;
    }
    if (cmd === 'resend-code') {
      if (!S.pendingVerification?.email) return;
      try {
        const res = await api('/api/auth/resend-code', {
          method: 'POST',
          body: JSON.stringify({ email: S.pendingVerification.email }),
        });
        S.pendingVerification.delivered = res.delivered;
        S.pendingVerification.previewCode = res.previewCode;
        S.authError = '';
        render();
        toast('Nový overovací kód bol odoslaný.');
      } catch (err) {
        S.authError = err.message;
        render();
      }
      return;
    }
    if (cmd === 'open-qr-public') {
      nav('qr');
      return;
    }
    if (cmd === 'enter-guest') {
      try {
        await loadBootstrap();
        S.qrEntry = false;
        nav('home');
        toast('Prezeráš si ScanIn v obmedzenom režime hosťa.');
      } catch (err) {
        S.authError = err.message;
        render();
      }
      return;
    }
    if (cmd === 'google-signin') {
      if (S.config.allowDemoGoogle && !S.config.googleClientId) {
        const email = prompt('Demo Google prihlásenie — zadaj Google e-mail:', 'student.google@gmail.com');
        if (!email) return;
        const name = prompt('Meno z Google účtu:', email.split('@')[0]) || 'Google Študent';
        try {
          await api('/api/auth/google', {
            method: 'POST',
            body: JSON.stringify({ demoEmail: email, demoName: name }),
          });
          await loadBootstrap();
          nav('home');
          toast('Prihlásený cez Demo Google účet.');
        } catch (err) {
          toast(err.message);
        }
      } else {
        toast('Na reálne Google prihlásenie nastav GOOGLE_CLIENT_ID v súbore .env na serveri.');
      }
      return;
    }
    if (cmd === 'logout') {
      try {
        await api('/api/auth/logout', { method: 'POST' });
      } catch {}
      S.user = null;
      S.isGuest = false;
      S.mySubjectIds = [];
      S.requests = [];
      S.messages = [];
      S.meetings = [];
      S.authTab = 'login';
      S.authError = '';
      nav('auth');
      toast('Odhlásený.');
      return;
    }
    if (cmd === 'delete-account') {
      if (!confirm('Naozaj chceš natrvalo vymazať svoj účet aj všetky svoje dáta?')) return;
      try {
        await api('/api/auth/account', { method: 'DELETE' });
        S.user = null;
        S.isGuest = false;
        S.mySubjectIds = [];
        S.mySubjectTerms = {};
        S.requests = [];
        S.messages = [];
        S.meetings = [];
        S.readAt = {};
        S.requestSeen = {};
        S.mentorEdit = null;
        S.mentorEditOwner = null;
        S.pendingVerification = null;
        S.authTab = 'register';
        S.authError = '';
        nav('auth');
        toast('Účet bol vymazaný.');
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    if (cmd === 'update-qr-url') {
      const inp = $('qrUrlInput');
      if (inp && inp.value.trim()) {
        S.qrTargetUrl = inp.value.trim();
        render();
        toast('QR kód aktualizovaný.');
      }
      return;
    }
    if (cmd === 'download-qr') {
      const box = $('qrSvgBox');
      if (!box) return;
      const blob = new Blob([box.innerHTML], { type: 'image/svg+xml;charset=utf-8' });
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = 'scanin-qr.svg';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 5000);
      return;
    }
    if (cmd === 'simulate-qr') {
      try {
        await api('/api/auth/logout', { method: 'POST' });
      } catch {}
      window.location.href = '/?entry=qr';
      return;
    }
    if (cmd === 'ics-check') {
      document.querySelectorAll('#icsForm input[type=checkbox]').forEach((el) => {
        el.checked = val === 'all';
      });
      return;
    }
    if (cmd === 'settheme') {
      setTheme(val);
      render();
      return;
    }
    if (cmd === 'theme') {
      setTheme(activeTheme === 'dark' ? 'light' : 'dark');
      render();
      return;
    }
    if (cmd === 'nav') {
      if (['newquestion', 'schedule', 'newsubject', 'requests', 'messages', 'mentorprofile', 'meetings'].includes(val)) {
        if (!requireRegistered('Táto sekcia')) return;
      }
      if (val === 'requests' && S.user) {
        const pendingMine = S.requests.filter((r) => r.mentorId === S.user.id && !S.requestSeen[`${S.user.id}:${r.id}`]);
        await Promise.all(
          pendingMine.map((r) => api(`/api/requests/${encodeURIComponent(r.id)}/seen`, { method: 'POST' }).catch(() => {}))
        );
        await loadBootstrap();
      }
      nav(val);
      return;
    }
    if (cmd === 'choose-catalog') {
      const x = getSubject(val);
      if (x && $('catalogInput')) {
        $('catalogInput').value = x.title;
        $('catalogInput').dataset.catalogId = x.id;
        $('catalogSuggestions').innerHTML = `<div class="catalog-badge">Vybrané: ${esc(x.faculty)}</div>`;
      }
      return;
    }
    if (cmd === 'subject') {
      nav('subject', { subjectId: val });
      return;
    }
    if (cmd === 'question') {
      nav('question', { questionId: val });
      return;
    }
    if (cmd === 'new-question') {
      if (!requireRegistered('Položenie otázky')) return;
      nav('newquestion', { subjectId: val });
      return;
    }
    if (cmd === 'term') {
      S.term = val;
      render();
      return;
    }
    if (cmd === 'faculty') {
      S.catalogFaculty = val;
      render();
      return;
    }
    if (cmd === 'filter') {
      S.filter = val;
      render();
      return;
    }
    if (cmd === 'mentor') {
      if (!requireRegistered('Oslovenie mentora')) return;
      S.mentorId = val;
      nav('mentor');
      return;
    }
    if (cmd === 'mentor-pick') {
      if (!Array.isArray(S.mentorEdit)) S.mentorEdit = [...(profileById(S.user?.id)?.subjectIds || [])];
      if (!S.mentorEdit.includes(val)) S.mentorEdit.push(val);
      render();
      return;
    }
    if (cmd === 'mentor-unpick') {
      S.mentorEdit = (S.mentorEdit || []).filter((x) => x !== val);
      render();
      return;
    }
    if (cmd === 'toggle-subject') {
      if (!requireRegistered('Úprava predmetov')) return;
      try {
        await api(`/api/my-subjects/${encodeURIComponent(val)}/toggle`, { method: 'POST' });
        await loadBootstrap();
        render();
        toast('Zoznam predmetov aktualizovaný.');
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    if (cmd === 'remove-subject') {
      if (!requireRegistered('Odstránenie predmetu')) return;
      if (!confirm('Odstrániť tento predmet z mojich predmetov? Otázky ostatných študentov zostanú zachované.')) return;
      try {
        await api(`/api/my-subjects/${encodeURIComponent(val)}`, { method: 'DELETE' });
        await loadBootstrap();
        nav('subjects');
        toast('Predmet bol odstránený z mojich predmetov.');
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    if (cmd === 'solve' || cmd === 'reopen') {
      if (!requireRegistered('Zmena stavu otázky')) return;
      try {
        await api(`/api/questions/${encodeURIComponent(val)}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ solved: cmd === 'solve' }),
        });
        await loadBootstrap();
        render();
        toast('Stav otázky aktualizovaný.');
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    if (cmd === 'decide') {
      try {
        await api(`/api/requests/${encodeURIComponent(args[0])}/decision`, {
          method: 'PATCH',
          body: JSON.stringify({ action: args[1] }),
        });
        await loadBootstrap();
        render();
        toast('Stav žiadosti zmenený.');
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    if (cmd === 'chat') {
      if (!requireRegistered('Súkromný chat')) return;
      S.requestId = val;
      await api(`/api/requests/${encodeURIComponent(val)}/read`, { method: 'POST' }).catch(() => {});
      await loadBootstrap();
      nav('chat');
      return;
    }
    if (cmd === 'edit-request') {
      const r = requestById(val);
      if (!r) return;
      const content = prompt('Upraviť pôvodnú správu:', r.description || '');
      if (content === null) return;
      try {
        await api(`/api/requests/${encodeURIComponent(val)}`, {
          method: 'PATCH',
          body: JSON.stringify({ description: content }),
        });
        await loadBootstrap();
        render();
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    if (cmd === 'delete-request') {
      if (!confirm('Odstrániť pôvodnú správu?')) return;
      try {
        await api(`/api/requests/${encodeURIComponent(val)}`, { method: 'DELETE' });
        await loadBootstrap();
        render();
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    if (cmd === 'edit-message') {
      const msg = S.messages.find((x) => x.id === val);
      if (!msg) return;
      const content = prompt('Upraviť správu:', msg.body);
      if (content === null) return;
      try {
        await api(`/api/messages/${encodeURIComponent(val)}`, {
          method: 'PATCH',
          body: JSON.stringify({ body: content }),
        });
        await loadBootstrap();
        render();
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    if (cmd === 'delete-message') {
      if (!confirm('Odstrániť správu?')) return;
      try {
        await api(`/api/messages/${encodeURIComponent(val)}`, { method: 'DELETE' });
        await loadBootstrap();
        render();
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    if (cmd === 'meeting') {
      try {
        await api(`/api/meetings/${encodeURIComponent(args[0])}`, {
          method: 'PATCH',
          body: JSON.stringify({ action: args[1] }),
        });
        await loadBootstrap();
        render();
      } catch (err) {
        toast(err.message);
      }
      return;
    }
  }

  function formData(form) {
    return Object.fromEntries(new FormData(form).entries());
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (b) {
      e.preventDefault();
      doAction(b.dataset.act);
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role="button"][data-act]')) {
      e.preventDefault();
      doAction(e.target.dataset.act);
    }
  });

  document.addEventListener('input', (e) => {
    if (e.target.id === 'catalogInput') {
      delete e.target.dataset.catalogId;
      const found = catalogSearch(e.target.value, $('catalogFaculty')?.value || 'all');
      const box = $('catalogSuggestions');
      if (box) {
        box.innerHTML = found.length
          ? found
              .map(
                (x) =>
                  `<button type="button" data-act="choose-catalog:${esc(x.id)}">${esc(x.title)}<small>${esc(
                    x.faculty
                  )}</small></button>`
              )
              .join('')
          : '<div class="catalog-badge">Tento predmet zatiaľ nemáme v katalógu. Môžeš ho pridať zadaným názvom.</div>';
      }
      return;
    }
    if (e.target.id === 'mentorCourseSearch') {
      const q = normalize(e.target.value.trim());
      $('mentorCourseOptions').innerHTML =
        q.length >= 2
          ? S.subjects
              .filter((s) => normalize(s.title).includes(q) && !S.mentorEdit?.includes(s.id))
              .slice(0, 12)
              .map((s) => `<button type="button" data-act="mentor-pick:${esc(s.id)}">${esc(s.title)}</button>`)
              .join('') || '<div class="catalog-badge">Žiadny ďalší predmet</div>'
          : '<div class="catalog-badge">Napíš aspoň 2 znaky</div>';
      return;
    }
    if (e.target.id === 'newQuestionTitle') {
      showSimilarQuestions(e.target.value);
      return;
    }
    if (e.target.id === 'subjectSearch') {
      S.subjectQuery = e.target.value;
      applySearch('subject');
      return;
    }
    if (e.target.id === 'questionSearch') {
      S.questionQuery = e.target.value;
      applySearch('question');
    }
  });

  document.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const d = formData(f);

    if (f.id === 'registerForm') {
      try {
        const emailVal = String(d.email || '').trim().toLowerCase();
        const allowed = S.config.allowedEmailDomains || [];
        if (allowed.length && !allowed.some((dom) => emailVal.endsWith(`@${dom}`))) {
          S.authError = `Zadaj svoju študentskú adresu (${allowed.map((dom) => '@' + dom).join(', ')}).`;
          render();
          return;
        }
        const res = await api('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify(d),
        });
        S.authError = '';
        if (res.verificationRequired) {
          S.pendingVerification = {
            email: res.email,
            delivered: res.delivered,
            previewCode: res.previewCode,
          };
          render();
          toast(res.delivered ? 'Overovací kód bol odoslaný na e-mail.' : 'Zadaj overovací kód.');
          return;
        }
        S.qrEntry = false;
        await loadBootstrap();
        nav('home');
        toast('Účet vytvorený! Vitaj v ScanIn.');
      } catch (err) {
        S.authError = err.message;
        render();
      }
      return;
    }

    if (f.id === 'verifyEmailForm') {
      if (!S.pendingVerification?.email) return;
      try {
        await api('/api/auth/verify-email', {
          method: 'POST',
          body: JSON.stringify({
            email: S.pendingVerification.email,
            code: d.code,
          }),
        });
        S.authError = '';
        S.pendingVerification = null;
        S.qrEntry = false;
        await loadBootstrap();
        nav('home');
        toast('Študentský účet TUKE overený! Vitaj v ScanIn.');
      } catch (err) {
        S.authError = err.message;
        render();
      }
      return;
    }

    if (f.id === 'loginForm') {
      try {
        await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify(d),
        });
        S.authError = '';
        S.qrEntry = false;
        await loadBootstrap();
        nav('home');
        toast('Vitaj späť!');
      } catch (err) {
        S.authError = err.message;
        render();
      }
      return;
    }

    if (f.id === 'pasteScheduleForm') {
      S.ics = timetableCandidates(d.scheduleText || '');
      render();
      toast(S.ics.length ? 'Skontroluj názvy predmetov.' : 'Nenašli sa názvy predmetov.');
      return;
    }

    if (f.id === 'profileForm') {
      try {
        await api('/api/profile', {
          method: 'PUT',
          body: JSON.stringify({ name: d.name, faculty: d.faculty }),
        });
        await loadBootstrap();
        render();
        toast('Profil uložený.');
      } catch (err) {
        toast(err.message);
      }
      return;
    }

    if (f.id === 'mentorProfileForm') {
      try {
        await api('/api/mentor-profile', {
          method: 'PUT',
          body: JSON.stringify({
            year: d.year,
            languages: d.languages,
            bio: d.bio,
            faculty: d.faculty,
            isMentor: Boolean(f.elements['isMentor']?.checked),
            subjectIds: Array.isArray(S.mentorEdit) ? S.mentorEdit : [],
          }),
        });
        S.mentorEdit = null;
        await loadBootstrap();
        nav('mentors');
        toast('Profil mentora uložený.');
      } catch (err) {
        toast(err.message);
      }
      return;
    }

    if (f.id === 'subjectForm') {
      try {
        const res = await api('/api/subjects', {
          method: 'POST',
          body: JSON.stringify({
            catalogId: f.elements['title']?.dataset.catalogId || '',
            title: d.title,
            term: d.term,
            faculty: $('catalogFaculty')?.value === 'all' ? S.user?.faculty : $('catalogFaculty')?.value,
          }),
        });
        await loadBootstrap();
        nav('subject', { subjectId: res.subjectId });
        toast(
          res.matchMentor
            ? `Predmet uložený. Dostupný mentor: ${res.matchMentor}`
            : 'Predmet uložený.'
        );
      } catch (err) {
        toast(err.message);
      }
      return;
    }

    if (f.id === 'questionForm') {
      try {
        const res = await api('/api/questions', {
          method: 'POST',
          body: JSON.stringify(d),
        });
        await loadBootstrap();
        nav('question', { questionId: res.id });
        toast('Otázka zverejnená.');
      } catch (err) {
        toast(err.message);
      }
      return;
    }

    if (f.id === 'answerForm') {
      try {
        await api(`/api/questions/${encodeURIComponent(S.questionId)}/answers`, {
          method: 'POST',
          body: JSON.stringify({ body: d.body }),
        });
        await loadBootstrap();
        render();
        toast('Odpoveď pridaná.');
      } catch (err) {
        toast(err.message);
      }
      return;
    }

    if (f.id === 'icsForm') {
      const titles = [];
      S.ics.forEach((_, i) => {
        if (!f.elements[`check-${i}`]?.checked) return;
        const t = f.elements[`title-${i}`]?.value.trim().slice(0, 130);
        if (t && isReadableScheduleText(t)) titles.push(t);
      });
      try {
        const res = await api('/api/my-subjects/bulk', {
          method: 'POST',
          body: JSON.stringify({ titles }),
        });
        S.ics = [];
        S.importNotice = '';
        await loadBootstrap();
        nav('subjects');
        toast(`Pridané: ${res.added}. Preskočené/duplicitné: ${res.skipped}.`);
      } catch (err) {
        toast(err.message);
      }
      return;
    }

    if (f.id === 'requestForm') {
      try {
        await api('/api/requests', {
          method: 'POST',
          body: JSON.stringify({
            mentorId: S.mentorId,
            subjectId: d.subjectId,
            description: d.description,
          }),
        });
        await loadBootstrap();
        nav('requests');
        toast('Žiadosť bola odoslaná.');
      } catch (err) {
        toast(err.message);
      }
      return;
    }

    if (f.id === 'messageForm') {
      if (f.dataset.sending === '1') return;
      const file = f.elements['attachment']?.files?.[0];
      if (!String(d.body || '').trim() && !file) {
        toast('Napíš správu alebo prilož súbor.');
        return;
      }
      const btn = f.querySelector('button[type="submit"]');
      const restoreBtn = () => {
        delete f.dataset.sending;
        if (btn) {
          btn.disabled = false;
          btn.textContent = 'Odoslať správu';
        }
      };
      const sendMsg = async (attachment) => {
        try {
          await api(`/api/requests/${encodeURIComponent(S.requestId)}/messages`, {
            method: 'POST',
            body: JSON.stringify({ body: d.body, attachment }),
          });
          await loadBootstrap();
          render();
          toast(attachment ? 'Správa s prílohou odoslaná.' : 'Správa odoslaná.');
        } catch (err) {
          toast(err.message);
          restoreBtn();
        }
      };

      if (file) {
        if (file.size > 1000000 || !['image/png', 'image/jpeg', 'image/webp', 'application/pdf'].includes(file.type)) {
          toast('Povolené: PNG, JPEG, WEBP, PDF do 1 MB.');
          return;
        }
        f.dataset.sending = '1';
        if (btn) {
          btn.disabled = true;
          btn.textContent = 'Odosielam…';
        }
        const reader = new FileReader();
        reader.onload = () => sendMsg({ name: file.name.slice(0, 100), data: reader.result });
        reader.onerror = () => {
          toast('Prílohu sa nepodarilo načítať.');
          restoreBtn();
        };
        reader.readAsDataURL(file);
      } else {
        f.dataset.sending = '1';
        if (btn) {
          btn.disabled = true;
          btn.textContent = 'Odosielam…';
        }
        await sendMsg(undefined);
      }
      return;
    }

    if (f.id === 'meetingForm') {
      try {
        await api(`/api/requests/${encodeURIComponent(S.requestId)}/meetings`, {
          method: 'POST',
          body: JSON.stringify(d),
        });
        await loadBootstrap();
        render();
        toast('Stretnutie navrhnuté.');
      } catch (err) {
        toast(err.message);
      }
    }
  });

  document.addEventListener('change', async (e) => {
    if (e.target.id === 'catalogFaculty') {
      const f = $('catalogInput');
      if (f) f.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (e.target.id === 'newQuestionSubject') {
      showSimilarQuestions($('newQuestionTitle')?.value || '');
      return;
    }
    if (e.target.id === 'mentorSubjectFilter') {
      S.mentorSubject = e.target.value;
      render();
      return;
    }
    if (e.target.id === 'icsFile') {
      const file = e.target.files?.[0];
      if (!file) return;
      S.importNotice = `Načítavam ${file.name}…`;
      const info = document.querySelector('[role="status"]');
      if (info) info.textContent = S.importNotice;
      try {
        const result = await parseTimetable(file);
        S.ics = result;
        S.importNotice = `Súbor: ${file.name}\nRozpoznané predmety: ${result.length}. Skontroluj ich pred uložením.`;
        render();
        toast('Načítanie dokončené.');
      } catch (err) {
        S.ics = [];
        S.importNotice = `Nepodarilo sa načítať ${file.name}: ${err.message || String(err)}\nMôžeš skúsiť text vložiť do poľa nižšie.`;
        render();
      }
    }
  });

  let livePollBusy = false;

  function liveSyncSignature() {
    return JSON.stringify({
      r: S.requests.map((x) => [x.id, x.status, x.description, x.requestDeleted]),
      m: S.messages.map((x) => [x.id, x.body, x.editedAt, x.deleted, x.attachment?.name]),
      mt: S.meetings.map((x) => [x.id, x.status]),
      ra: S.readAt,
      rs: S.requestSeen,
    });
  }

  async function pollLiveUpdates() {
    if (
      livePollBusy ||
      document.visibilityState !== 'visible' ||
      !S.user ||
      S.isGuest ||
      S.view === 'auth'
    ) {
      return;
    }
    livePollBusy = true;
    const startUserId = S.user.id;
    const startView = S.view;
    const startRequestId = S.requestId;
    const beforeSig = liveSyncSignature();
    try {
      const data = await api('/api/bootstrap');
      if (
        !S.user ||
        S.user.id !== startUserId ||
        S.isGuest ||
        S.view !== startView ||
        S.requestId !== startRequestId ||
        data.isGuest ||
        data.user?.id !== startUserId
      ) {
        return;
      }

      const prevMsgs =
        startView === 'chat' && startRequestId
          ? S.messages.filter((m) => m.requestId === startRequestId)
          : [];
      const prevOpenReq =
        startView === 'chat' && startRequestId ? requestById(startRequestId) : null;
      const prevMeets =
        startView === 'chat' && startRequestId
          ? S.meetings.filter((m) => m.requestId === startRequestId)
          : [];

      applyBootstrapData(data);
      if (liveSyncSignature() === beforeSig) return;

      if (S.view === 'chat' && S.requestId === startRequestId) {
        const r = requestById(S.requestId);
        if (!r || !accepted(r) || !party(r)) {
          nav('messages');
          return;
        }
        const nextMsgs = S.messages.filter((m) => m.requestId === r.id);
        const nextMeets = S.meetings.filter((m) => m.requestId === r.id);
        const threadChanged =
          prevMsgs.length !== nextMsgs.length ||
          prevOpenReq?.description !== r.description ||
          prevOpenReq?.requestDeleted !== r.requestDeleted ||
          JSON.stringify(prevMsgs) !== JSON.stringify(nextMsgs);
        if (threadChanged) {
          const threadEl = document.querySelector('.chat-thread');
          if (threadEl) {
            const prevScroll = threadEl.scrollTop;
            threadEl.innerHTML = chatThreadHtml(r);
            if (nextMsgs.length > prevMsgs.length) {
              threadEl.scrollTop = threadEl.scrollHeight;
            } else {
              threadEl.scrollTop = prevScroll;
            }
          }
        }
        if (JSON.stringify(prevMeets) !== JSON.stringify(nextMeets)) {
          const meetingsEl = document.querySelector('.chat-meetings');
          if (meetingsEl) meetingsEl.innerHTML = chatMeetingsHtml(r);
        }
        const last = nextMsgs[nextMsgs.length - 1];
        const readKey = `${S.user.id}:${r.id}`;
        if (
          last &&
          last.senderId !== S.user.id &&
          (!S.readAt[readKey] || last.createdAt > S.readAt[readKey])
        ) {
          S.readAt[readKey] = last.createdAt;
          api(`/api/requests/${encodeURIComponent(r.id)}/read`, { method: 'POST' }).catch(() => {});
        }
        return;
      }

      if (
        ['messages', 'requests', 'meetings', 'home'].includes(S.view) &&
        !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)
      ) {
        const y = window.scrollY;
        render();
        window.scrollTo({ top: y, behavior: 'instant' });
      }
    } catch {
      // Ignore transient network errors during background sync
    } finally {
      livePollBusy = false;
    }
  }

  async function boot() {
    try {
      const me = await api('/api/auth/me');
      S.config = {
        allowGuestMode: me.allowGuestMode,
        googleClientId: me.googleClientId,
        allowDemoGoogle: me.allowDemoGoogle,
        allowedEmailDomains: me.allowedEmailDomains || ['student.tuke.sk'],
        requireEmailVerification: me.requireEmailVerification !== false,
      };
      if (me.authenticated) {
        await loadBootstrap();
        nav('home');
        if (S.qrEntry) {
          toast(`Vitaj späť, ${me.user.name}!`);
        }
      } else {
        S.authTab = S.qrEntry ? 'register' : 'login';
        nav('auth');
      }
    } catch (err) {
      S.authError = 'Nepodarilo sa pripojiť k serveru ScanIn.';
      nav('auth');
    }
  }

  boot();
  setInterval(pollLiveUpdates, 4000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pollLiveUpdates();
  });
})();
