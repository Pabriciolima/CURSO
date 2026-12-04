const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const code = fs.readFileSync(require('node:path').join(__dirname, '..', 'sync.js'), 'utf8');
const initial = () => ({completed: [], answers: {}});
const clone = value => JSON.parse(JSON.stringify(value));
const fields = ['completed','pythonDone','sqlDone','apiDone','agentDone','crewDone'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const makeCloud = () => {
  let data = initial();
  return {
    read: async () => ({data: {progress: clone(data)}}),
    async save(delta) {
      await sleep(10);
      for (const field of fields) {
        const remove = delta.remove[field] || [];
        data[field] = [...new Set([...(data[field] || []), ...(delta.add[field] || [])])].filter(x => !remove.includes(x));
      }
      for (const [key, value] of Object.entries(delta.answers)) {
        if (value === null) delete data.answers[key]; else data.answers[key] = value;
      }
      return {data: clone(data)};
    }
  };
};
function browser(cloud, cache = new Map()) {
  const read = () => JSON.parse(vm.runInContext('JSON.stringify(state)', ctx));
  const nodes = {}, events = {};
  let login;
  const ctx = vm.createContext({
    STORE: 'course', state: initial(), render(){}, nav(){}, confirm: () => true,
    setTimeout, clearTimeout,
    localStorage: {getItem: k=>cache.get(k) || null, setItem:(k,v)=>cache.set(k,v), removeItem:k=>cache.delete(k)},
    document:{getElementById: id=>nodes[id] ||= {}, addEventListener:(k,cb)=>events[k]=cb},
    window:{addEventListener:(k,cb)=>events[k]=cb, supabase:{createClient: () => ({
      auth: {onAuthStateChange: cb=>{login=cb;}},
      from: () => ({select: () => ({eq: () => ({maybeSingle: cloud.read})})}),
      rpc: (_n, args) => cloud.save(args.p_delta)
    })}}
  });
  vm.runInContext(code,ctx);
  return {
    cache, read, nodes, focus: () => events.focus(),
    start: () => login('INITIAL_SESSION', {user:{id:'same-account'}}),
    edit: js => vm.runInContext(js + ';window.courseSave()',ctx)
  };
}

test('dois aparelhos já abertos salvam aulas e respostas distintas sem perda', async () => {
  const cloud = makeCloud(), phone = browser(cloud), desktop = browser(cloud);
  phone.start(); desktop.start(); await sleep(25);
  phone.edit('state.completed.push(1); state.crewDone.push(2); state.answers[0]=1');
  desktop.edit('state.completed.push(3); state.sqlDone.push(4); state.answers[1]=0');
  await sleep(310);
  phone.focus(); desktop.focus(); await sleep(25);
  for (const b of [phone,desktop]) {
    const p=b.read();
    assert.deepEqual(p.completed.sort(),[1,3]);
    assert.deepEqual(p.crewDone,[2]);
    assert.deepEqual(p.sqlDone,[4]);
    assert.deepEqual(p.answers,{0:1,1:0});
  }
  phone.edit('state.completed = state.completed.filter(x => x !== 1)');
  desktop.edit('state.pythonDone.push(0)');
  await sleep(310); desktop.focus(); phone.focus(); await sleep(25);
  assert.deepEqual(desktop.read().completed,[3]);
  assert.deepEqual(phone.read().pythonDone,[0]);
});
test('enviar novamente depois de falha e recarregar não perde a aula local', async () => {
  const underlying = makeCloud(), cache = new Map();
  let offline = true;
  const cloud = {read:underlying.read, save: d => offline ? Promise.resolve({error: true}) : underlying.save(d)};
  const phone = browser(cloud, cache);
  phone.start(); await sleep(25);
  phone.edit('state.completed.push(2)');
  await sleep(305);
  assert.match(phone.nodes['sync-status'].textContent, /salvo neste dispositivo/);
  offline = false;
  const reopened = browser(cloud, cache);
  reopened.start(); await sleep(45);
  assert.deepEqual(reopened.read().completed,[2]);
  assert.deepEqual((await cloud.read()).data.progress.completed,[2]);
});
test('migra progresso antigo local sem substituir uma resposta salva na nuvem', async () => {
  const cloud = makeCloud();
  await cloud.save({add:{completed:[1]},remove:{},answers:{0:2}});
  const cache = new Map([['course:same-account',JSON.stringify({completed:[2],answers:{0:1,1:0}})]]);
  const desktop=browser(cloud,cache);
  desktop.start(); await sleep(60);
  assert.deepEqual(desktop.read().completed.sort(),[1,2]);
  assert.deepEqual(desktop.read().answers,{0:2,1:0});
});
