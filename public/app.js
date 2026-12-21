const $ = id => document.getElementById(id);
const icons = {
  grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2',
  play:'M6 4l13 8-13 8z', help:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 4 3q-1 .4-1 2M12 17h.01',
  box:'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10',
  report:'M3 21h18M5 17v-6h3v6zM11 17V4h3v13zM17 17V8h3v9z',
  audit:'M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M7 10l2 2 4-4',
  reply:'M3 5q0-2 2-2h14q2 0 2 2v11q0 2-2 2H9l-6 4zM8 8h8M8 12h5',
  download:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  copy:'M8 8h12v13H8zM4 16H3V3h12v1', search:'M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  const path = document.createElementNS(svg.namespaceURI,'path');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  path.setAttribute('d',icons[name]);
  svg.append(path);
  return svg;
}
function el(tag, text='', cls='') {
  const elem = document.createElement(tag);
  elem.className = cls;
  elem.textContent = text;
  return elem;
}
const services = {
  report:{name:'Shopify BI', task:'Weekly report', description:'Calculate sales, refunds and orders for a sample store.', choices:{'2026-11-16':'16–22 Nov 2026','2026-11-23':'23–29 Nov 2026','2026-11-30':'30 Nov–6 Dec 2026'}},
  audit:{name:'Sales', task:'Website audit', description:'Check a saved site for gaps in booking, contact and search.', choices:{'smiledental-ahd.in':'Dental clinic','chaitime-cafe.in':'Café','plainhttp-hotel.in':'Hotel'}},
  reply:{name:'Inbound', task:'Reply draft', description:'Draft an answer using the clinic’s sample knowledge base.', choices:{'in-g01':'Saturday hours','in-g02':'Cleaning price','in-g03':'Clinic location'}},
};
const storage = 'workforce.fixture.runs.v1';
let runs = [];
try {
  const saved = JSON.parse(localStorage.getItem(storage) || '[]');
  if (Array.isArray(saved)) runs = saved.filter(r => r && Object.hasOwn(services,r.key) && Object.hasOwn(services[r.key].choices,r.fixture) && ['Completed','Failed'].includes(r.status) && Number.isFinite(r.time) && Array.isArray(r.items)).slice(0,50);
} catch { /* Browser storage is optional. */ }
let selected = runs[0], busy = false, notice;
function announce(message) {
  clearTimeout(notice);
  $('announce').textContent = message;
  notice = setTimeout(()=> $('announce').textContent='',3500);
}
function save() {
  try { localStorage.setItem(storage, JSON.stringify(runs.filter(r=>r.status !== 'Running'))); }
  catch { announce('Browser storage unavailable. History is temporary.'); }
}
function button(label, glyph, click) {
  const b = el('button',label);
  b.prepend(icon(glyph));
  b.onclick = click;
  return b;
}
for (const item of document.querySelectorAll('[data-icon]')) item.prepend(icon(item.dataset.icon));
const inputs = {};
for (const [key,s] of Object.entries(services)) {
  const card = el('article'), title = el('div','','service-title'), tile = el('div','','tile '+key);
  tile.append(icon(key));
  const text = el('div');
  text.append(el('h2',s.name),el('small',s.task));
  title.append(tile,text);
  const actions = el('div','','actions'), select = el('select');
  select.setAttribute('aria-label',s.name+' scenario');
  for (const [id,label] of Object.entries(s.choices)) select.add(new Option(label,id));
  inputs[key] = select;
  const run = button('Run','play',()=>execute([[key,select.value]]));
  run.setAttribute('aria-label','Run '+s.name);
  run.id = 'go-'+key;
  actions.append(select,run);
  card.append(title,el('p',s.description),actions);
  $('cards').append(card);
}
const when = r => new Date(r.time).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
function showDetails() {
  const panel = $('details'), r = selected;
  panel.replaceChildren();
  $('copy').disabled = !r || r.status !== 'Completed';
  if (!r) {
    panel.append(el('div','Getting started','eyebrow'),el('h2','Try a weekly report'),el('p','Run Shopify BI to see calculated figures, their source records and the methods behind them.'));
    const run = button('Run Shopify BI','play',()=>execute([['report',inputs.report.value]]));
    panel.append(run);
    return;
  }
  const heading = el('div','','eyebrow');
  heading.append(el('span',services[r.key].name),el('span',r.status,'status '+r.status));
  panel.append(heading,el('h2',r.title),el('p',r.summary));
  for (const item of r.items) {
    const metric = el('div','','metric'), row = el('div','','row');
    if (r.key === 'report' && item.label === 'Net sales') metric.classList.add('primary');
    if (item.label === 'Draft') metric.append(el('div',item.value,'draft'));
    else {
      row.append(el('span',item.label),el('strong',item.value,['pass','fail','review'].includes(item.value)?item.value:''));
      metric.append(row);
    }
    if (item.detail) metric.append(el('small',item.detail));
    panel.append(metric);
  }
  if (r.status !== 'Running') {
    const retry = button('Run again','play',()=>execute([[r.key,r.fixture]]));
    retry.className='rerun';
    retry.disabled=busy;
    panel.append(retry);
  }
}
function render() {
  const list = $('rows'), search = $('search').value.trim().toLowerCase(), status = $('filter').value;
  list.replaceChildren();
  $('count').textContent = runs.length;
  $('export').disabled = $('clear').disabled = busy || !runs.length;
  $('batch').disabled = busy;
  for (const input of document.querySelectorAll('.actions button,.actions select')) input.disabled = busy;
  for (const r of runs) {
    const s = services[r.key];
    if ((status && r.status !== status) || ![s.name,s.task,s.choices[r.fixture],r.summary].join(' ').toLowerCase().includes(search)) continue;
    const entry = el('button','','run'), title = el('span',s.name+' · '+s.task);
    title.append(el('small',s.choices[r.fixture]+' · '+when(r)));
    entry.setAttribute('aria-pressed',String(selected === r));
    const name = el('span','','name');
    const mark = el('span','','tile '+r.key);
    mark.append(icon(r.key));
    name.append(mark,title);
    entry.append(name,el('span',r.status,'status '+r.status),el('span',r.ms == null?'—':r.ms+' ms','ms'));
    entry.onclick = () => {
      selected = r;
      for (const b of list.children) b.setAttribute('aria-pressed',String(b === entry));
      showDetails();
      if (matchMedia('(max-width:735px)').matches) document.querySelector('.result').focus();
    };
    list.append(entry);
  }
  if (!list.children.length) {
    const blank = el('div','','empty');
    blank.append(icon('clock'),el('strong',runs.length?'No matching runs':'No runs yet'),el('p',runs.length?'Change the filter or search term.':'Your completed runs will appear here.'));
    list.append(blank);
  }
  showDetails();
}
async function execute(jobs) {
  if (busy) return;
  busy = true;
  $('filter').value = $('search').value = '';
  let failed = 0;
  try {
    for (const [key,fixture] of jobs) {
      const s = services[key], start = performance.now();
      const r = {key,fixture,time:Date.now(),status:'Running',title:s.task,summary:'Running '+s.choices[fixture]+'…',items:[]};
      runs.unshift(r);
      runs.length = Math.min(50,runs.length);
      selected = r;
      const btn = $('go-'+key);
      btn.textContent = 'Running…';
      render();
      try {
        const response = await fetch('/api/run?'+new URLSearchParams({service:key,fixture}),{method:'POST',headers:{'X-Workforce':'fixture'},signal:AbortSignal.timeout(20000)});
        const data = await response.json();
        if (!response.ok || !Array.isArray(data.items)) throw new Error('Run failed');
        Object.assign(r,{title:data.title,summary:data.summary,items:data.items,status:'Completed'});
      } catch {
        r.status='Failed';
        r.summary='Could not finish this scenario. Check the dashboard server and retry.';
        failed++;
      }
      r.ms=Math.round(performance.now()-start);
      btn.replaceChildren(icon('play'),'Run');
      save();
    }
  } finally {
    busy=false;
    render();
    if (matchMedia('(max-width:735px)').matches) document.querySelector('.result').focus();
    announce(failed ? failed+' failed. Select the run to retry.' : jobs.length === 1 ? 'Run completed' : 'All services completed');
  }
}
$('batch').onclick=()=>execute(Object.entries(inputs).map(([k,s])=>[k,s.value]));
$('search').oninput=render;
$('filter').onchange=render;
$('copy').onclick=async()=>{
  const r=selected;
  const lines=[r.title,r.summary,...r.items.map(i=>i.label+' — '+i.value+(i.detail?' · '+i.detail:''))];
  try { await navigator.clipboard.writeText(lines.join('\n')); announce('Copied result'); }
  catch { announce('Clipboard unavailable. Select the result text to copy it.'); }
};
$('export').onclick=()=>{
  const a=el('a');
  a.href=URL.createObjectURL(new Blob([JSON.stringify(runs,null,2)],{type:'application/json'}));
  a.download='workforce-runs.json';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};
$('help').onclick=()=>$('guide').showModal();
$('clear').onclick=()=>{ $('confirm').returnValue=''; $('confirm').showModal(); };
$('confirm').onclose=()=>{
  if ($('confirm').returnValue !== 'clear' || busy) return;
  runs=[]; selected=undefined; save(); render();
};
for (const key of ['home','logs']) $(key).onclick=()=>{
  $('services').hidden=key==='logs';
  $('crumb').textContent=key==='logs'?'Run history':'Services';
  $(key).setAttribute('aria-current','page');
  $(key==='home'?'logs':'home').removeAttribute('aria-current');
};
render();
