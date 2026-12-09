(() => {
  'use strict';
  const status = document.getElementById('sync-status');
  const form = document.getElementById('sync-form');
  const out = document.getElementById('sync-out');
  const done = ['completed', 'pythonDone', 'sqlDone', 'apiDone', 'agentDone', 'crewDone','mcpDone','ragDone','automationDone','securityDone','deployDone','finalProjectDone'];
  const object = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const list = v => Array.isArray(v) ? v.filter(x => typeof x === 'string' || Number.isInteger(x)) : [];
  const empty = () => ({add: {}, remove: {}, answers: {}, set: {}});
  const changes = patch => Object.values(patch).some(group => Object.keys(group).length);
  const read = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
  const write = (key, value) => {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  };
  const copy = value => JSON.parse(JSON.stringify(value));
  const say = text => { status.textContent = text; };

  // Later operations on the same lesson take precedence; operations on other lessons accumulate.
  function combine(first, last) {
    const next = empty();
    for (const field of done) {
      const add = new Set(list(first.add[field]));
      const remove = new Set(list(first.remove[field]));
      for (const item of list(last.add[field])) { remove.delete(item); add.add(item); }
      for (const item of list(last.remove[field])) { add.delete(item); remove.add(item); }
      if (add.size) next.add[field] = [...add];
      if (remove.size) next.remove[field] = [...remove];
    }
    next.answers = {...first.answers, ...last.answers};
    next.set = {...first.set, ...last.set};
    return next;
  }

  function apply(base, patch) {
    const next = {...object(base), ...patch.set};
    for (const field of done) {
      const removed = new Set(list(patch.remove[field]));
      next[field] = [...new Set([...list(next[field]), ...list(patch.add[field])])].filter(x => !removed.has(x));
    }
    next.answers = {...object(next.answers)};
    for (const [field, value] of Object.entries(patch.answers)) {
      if (value === null) delete next.answers[field];
      else next.answers[field] = value;
    }
    return next;
  }

  function diff(before, after) {
    const patch = empty();
    for (const field of done) {
      const was = new Set(list(before[field]));
      const now = new Set(list(after[field]));
      const add = [...now].filter(x => !was.has(x));
      const remove = [...was].filter(x => !now.has(x));
      if (add.length) patch.add[field] = add;
      if (remove.length) patch.remove[field] = remove;
    }
    const oldAnswers = object(before.answers), answers = object(after.answers);
    for (const k of new Set([...Object.keys(oldAnswers), ...Object.keys(answers)])) {
      if (/^\d+$/.test(k) && oldAnswers[k] !== answers[k]) patch.answers[k] = answers[k] ?? null;
    }
    for (const [key, value] of Object.entries(after)) {
      if (!done.includes(key) && key !== 'answers' && JSON.stringify(before[key]) !== JSON.stringify(value)) {
        patch.set[key] = value;
      }
    }
    return patch;
  }

  function recovery(base, local) {
    const patch = empty();
    for (const field of done) {
      const added = list(local[field]).filter(x => !list(base[field]).includes(x));
      if (added.length) patch.add[field] = added;
    }
    for (const [key, value] of Object.entries(object(local.answers))) {
      if (/^\d+$/.test(key) && !Object.hasOwn(object(base.answers), key)) patch.answers[key] = value;
    }
    return patch;
  }

  if (!window.supabase) { say('Serviço de login indisponível'); return; }
  const client = window.supabase.createClient('https://zndvsbenqbxdrxvlypjj.supabase.co','sb_publishable_0vODNFyOMhYlgTWu-Pdmzw_MmwcJkBA');
  let session = null, timer;

  const keyFor = id => STORE + ':' + id + ':sync-v1';
  const active = s => session === s;
  const persist = s => write(keyFor(s.id), {
    progress: state,
    pending: combine(s.inFlight, s.pending),
    migrated: s.ready
  });

  function show(next, updatePage = true) {
    const changed = JSON.stringify(state) !== JSON.stringify(next);
    state = next;
    if (!changed || !updatePage) return;
    if (document.activeElement?.matches('textarea,input,select,[contenteditable="true"]')) nav();
    else render();
  }

  function sync(s, pull = false) {
    s.queue = s.queue.catch(() => {}).then(async () => {
      if (!active(s) || !s.ready) return;
      let stored = true;
      try {
        if (changes(s.pending)) {
          s.inFlight = s.pending;
          s.pending = empty();
          stored = persist(s);
          say('Salvando…');
          const {data, error} = await client.rpc('agentlab_save_course_delta', {p_delta: s.inFlight});
          if (!active(s)) return;
          if (error) throw error;
          s.inFlight = empty();
          show(apply(data, s.pending));
          s.previous = copy(state);
          stored = persist(s);
        } else if (pull) {
          const {data, error} = await client.from('course_progress').select('progress').eq('user_id', s.id).maybeSingle();
          if (!active(s)) return;
          if (error) throw error;
          // Keep edits made while the refresh was in flight.
          show(apply(data?.progress, s.pending));
          s.previous = copy(state);
          stored = persist(s);
        } else return;
        if (changes(s.pending)) say('Salvando…');
        else say(stored ? 'Progresso sincronizado' : 'Progresso sincronizado na nuvem');
      } catch {
        if (!active(s)) return;
        s.pending = combine(s.inFlight, s.pending);
        s.inFlight = empty();
        stored = persist(s);
        say(stored ? 'Falha ao sincronizar. O progresso está salvo neste dispositivo.' : 'Falha ao salvar. Mantenha a página aberta e tente reconectar.');
      }
    });
    return s.queue;
  }

  window.courseSave = () => {
    const s = session;
    if (!s) { write(STORE, state); return; }
    s.pending = combine(s.pending, diff(s.previous, state));
    s.previous = copy(state);
    persist(s);
    say('Salvando…');
    clearTimeout(timer);
    timer = setTimeout(() => sync(s), 250);
  };

  async function load(user) {
    clearTimeout(timer);
    form.hidden = Boolean(user);
    out.hidden = !user;
    if (!user) {
      session = null;
      show(apply(read(STORE), empty()), false);
      render();
      say('Entre para sincronizar');
      return;
    }
    const record = read(keyFor(user.id));
    const s = {id: user.id, ready: false, pending: record?.pending || empty(), inFlight: empty(), queue: Promise.resolve()};
    session = s;
    const legacy = record?.migrated ? {} : object(read(STORE + ':' + user.id));
    const local = record?.progress || legacy;
    show(apply(local, empty()), false);
    s.previous = copy(state);
    render();
    say('Carregando progresso…');
    let cloud, error;
    try {
      const result = await client.from('course_progress').select('progress').eq('user_id', s.id).maybeSingle();
      cloud = result.data?.progress;
      error = result.error;
    } catch (failure) { error = failure; }
    if (!active(s)) return;
    const base = error ? local : cloud;
    let imported = recovery(base ?? {}, legacy);
    if (error) imported = recovery({}, legacy);
    const guest = object(read(STORE));
    const includeGuest = Object.keys(guest).length && confirm('Importar o progresso local deste navegador para sua conta?');
    if (includeGuest) imported = combine(imported, recovery(apply(base, imported), guest));
    s.pending = combine(imported, s.pending);
    show(apply(base, s.pending), false);
    s.previous = copy(state);
    s.ready = true;
    if (persist(s) && includeGuest) {
      try { localStorage.removeItem(STORE); } catch {}
    }
    render();
    if (changes(s.pending)) await sync(s);
    else say(error ? 'Não foi possível consultar a nuvem. Tente reconectar.' : 'Progresso sincronizado');
  }

  form.onsubmit = async e => {
    e.preventDefault();
    const email = form.email.value, password = form.password.value;
    const signup = e.submitter?.value === 'signup';
    say('Aguarde…');
    try {
      const {error, data} = signup ? await client.auth.signUp({email, password})
        : await client.auth.signInWithPassword({email, password});
      if (error) say(error.message);
      else if (signup && !data.session) say('Confirme o cadastro pelo e-mail e depois entre.');
    } catch { say('Não foi possível entrar. Verifique a conexão.'); }
    finally { form.password.value = ''; }
  };
  out.onclick = async () => {
    clearTimeout(timer);
    if (session) await sync(session);
    await client.auth.signOut();
  };
  client.auth.onAuthStateChange((event, auth) => {
    if (event === 'INITIAL_SESSION' || event === 'SIGNED_OUT' || (event === 'SIGNED_IN' && auth?.user.id !== session?.id)) {
      setTimeout(() => load(auth?.user || null), 0);
    }
  });
  function refresh() { if (session) sync(session, true); }
  window.addEventListener('online', refresh);
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', () => {
    if (!session) return;
    clearTimeout(timer);
    if (document.hidden) sync(session);
    else refresh();
  });
})();
