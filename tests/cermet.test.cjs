// Run with: node --test tests/cermet.test.cjs
// Executes the actual inline calculator logic without external dependencies.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function loadCalculator(){
  class ClassList {
    constructor(){ this.names = new Set(); }
    toggle(name, force){
      const add = force === undefined ? !this.names.has(name) : !!force;
      if(add) this.names.add(name); else this.names.delete(name);
      return add;
    }
    add(...names){ names.forEach(n => this.names.add(n)); }
    remove(...names){ names.forEach(n => this.names.delete(n)); }
    contains(name){ return this.names.has(name); }
  }
  class Element {
    constructor(id){ this.id=id; this._value=''; this.children=[]; this.classList=new ClassList(); this.style={}; this.textContent=''; }
    set value(v){
      const str=String(v);
      this._value = this.children.length && !this.children.some(c => c.value === str) ? '' : str;
    }
    get value(){ return this._value; }
    replaceChildren(...children){ this.children=children; this._value=children[0]?.value || ''; }
    add(child){ this.children.push(child); }
    querySelector(){ return new Element('child'); }
  }
  class Option { constructor(text,value){ this.text=text; this.value=String(value); } }
  const elements = new Map();
  const get = id => { if(!elements.has(id)) elements.set(id,new Element(id)); return elements.get(id); };
  const document = { getElementById:get, addEventListener(){}, documentElement:{classList:new ClassList()} };
  const matchMedia = () => ({matches:false});
  const ctx=vm.createContext({document,window:{matchMedia,addEventListener(){}},navigator:{maxTouchPoints:0},
    matchMedia,location:{protocol:'file:'},Option,console,setTimeout,clearTimeout});
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  vm.runInContext(script,ctx,{filename:'index.html'});
  const api=vm.runInContext('({app, materialList, CERMET_ROWS, cermetCandidates, cermetValues, calcDisk, addCermetMaterials, formatTime})',ctx);
  api.addCermetMaterials();
  const app=api.app;
  app.mode='cermet'; app.isPipe=false;
  app.render = d => { app.lastRendered=d; };
  app.showEmpty = msg => { app._last=null; app.emptyMessage=msg; };
  get('sizeInput').value='100'; get('wallInput').value='10'; get('bladeDiaInput').value='350';
  get('zManualInput').value=''; get('rpmManualInput').value=''; get('corrRange').value='0';
  get('cermetCorrTarget').value='both';
  function select(name){
    const mat=api.materialList.find(m => m.name === name);
    assert.ok(mat, `Material ${name} is absent`);
    app.selectedMat=mat; app.cermetRow=''; app.cermetVariant='base';
    app.calculate();
    return app._last;
  }
  return {...api, get, select};
}

test('steel 45 uses the Excel baseline, exposes the commented alternative and calculates feed from the selected speed', () => {
  const c=loadCalculator(); const d=c.select('45');
  assert.equal(d.vc,115); assert.equal(d.fz,0.07); assert.equal(d.rpm,104.59);
  assert.equal(d.toolParamVal,40); assert.equal(d.vf,292.85);
  assert.equal(c.get('cermetVariantCard').classList.contains('hidden'),false);
  assert.match(c.get('cermetVariantHint').textContent,/повышенн/);
  assert.match(d.sourceInfo,/строка 21/);
  assert.match(d.sourceInfo,/Kv автоматически не применяется/);
  c.app.cermetVariant='alt'; c.app.calculate();
  assert.equal(c.app._last.fz,0.05); assert.equal(c.app._last.vf,209.18);
  assert.match(c.app._last.sourceInfo,/повышенн/);
});

test('an ambiguous grade requires an explicit row and respects each row’s characteristics', () => {
  const c=loadCalculator();
  assert.equal(c.select('45Г2'),null);
  assert.match(c.app.emptyMessage,/Выберите строку/);
  assert.deepEqual(c.get('cermetRowSelect').children.map(o=>o.value),['','32','36']);
  c.app.cermetRow='32'; c.app.calculate(); assert.equal(c.app._last.vc,85);
  c.app.cermetRow='36'; c.app.calculate(); assert.equal(c.app._last.vc,89);
  c.app.cermetVariant='alt'; c.app.calculate(); assert.equal(c.app._last.fz,.05);
});

test('exact grades take precedence over aliases; an alias and a missing grade are disclosed', () => {
  const c=loadCalculator();
  assert.equal(c.select('40Х').vc,80); assert.match(c.app._last.sourceInfo,/строка 53; марка/);
  assert.equal(c.select('55').vc,100); assert.match(c.app._last.sourceInfo,/строка 22; аналог/);
  assert.equal(c.select('AISI 304'),null); assert.match(c.app.emptyMessage,/нет данных/);
  c.app.mode='circular'; c.app.calculate();
  assert.ok(c.app._last); assert.match(c.app._last.sourceInfo,/базовые режимы/);
});

test('manual correction changes the two starting parameters and manually specified RPM controls feed', () => {
  const c=loadCalculator(); c.get('corrRange').value='10';
  let d=c.select('45'); assert.equal(d.vc,126.5); assert.match(d.correctionInfo, /Vf.*\+21%/); assert.equal(d.fz,.077); assert.equal(d.rpm,115.05);
  c.get('rpmManualInput').value='100'; c.app.calculate(); d=c.app._last;
  assert.equal(d.rpm,100); assert.equal(d.vc,109.96); assert.equal(d.vf,308);
  assert.ok(d.alerts.some(a=>a.text.includes('Обороты заданы вручную')));
});

test('all 61 source rows use their own Vc/fz, and calculated feed, time and actual teeth are consistent', () => {
  const c=loadCalculator(); assert.equal(c.CERMET_ROWS.length,61);
  for(const row of c.CERMET_ROWS){
    for(const variant of ['base', ...(row.vc.length>1 || row.fz.length>1 ? ['alt'] : [])]){
      const params=c.cermetValues(row,variant);
      const d=c.calcDisk('circular','Легированная',100,false,0,350,0,{cermet:{row,match:'марка'},cermetVariant:variant});
      assert.equal(d.vc,params.vc,`row ${row.row}, ${variant} speed`);
      assert.equal(d.fz,params.fz,`row ${row.row}, ${variant} feed per tooth`);
      const exactRpm=params.vc*1000/(Math.PI*350);
      const exactFeed=params.fz*d.toolParamVal*exactRpm;
      assert.equal(d.vf,Number(exactFeed.toPrecision(5)),`row ${row.row}, ${variant} feed`);
      assert.ok(Math.abs(d.timeMin-100/exactFeed)<1e-10,`row ${row.row}, ${variant} time`);
      for(const v of d.variants.list){
        assert.ok(Math.abs(v.actualZi-d.variants.L*v.Z/(Math.PI*350))<1e-10);
        assert.equal(v.Z%2,0);
      }
    }
  }
});

test('a low manual RPM does not manufacture a minimum feed or a zero cutting speed', () => {
  const c=loadCalculator(); const row=c.cermetCandidates('45')[0];
  const d=c.calcDisk('circular','Углеродистая',100,false,0,350,0,{cermet:row,cermetVariant:'base',rpm:.1});
  assert.equal(d.vc,.11); assert.equal(d.rpm,.1); assert.equal(d.vf,.28);
  assert.ok(!d.alerts.some(a=>/длина дуги.*впадин/.test(a.text)));
});

test('a variant with an unexplained parenthesized value is labeled as unspecified', () => {
  const c=loadCalculator(); c.select('20ХГНМ');
  c.app.cermetVariant='alt'; c.app.calculate();
  assert.equal(c.app._last.fz,.07);
  assert.match(c.app._last.sourceInfo,/условие в таблице не указано/);
  assert.match(c.get('cermetVariantHint').textContent,/условие в таблице не указано/);
});

test('the 2024 workbook solid blank example matches the cached values in D13:F17', () => {
  const c=loadCalculator();
  const mode={cermet:{row:{...c.cermetCandidates('45')[0].row,vc:[65],fz:[.035]},match:'марка'}};
  const calc=z=>c.calcDisk('circular','Углеродистая',130,false,0,800,0,{...mode,z});
  const auto=calc(0);
  assert.deepEqual(Array.from(auto.variants.list,v=>v.Z),[58,78,98]);
  assert.equal(auto.toolParamVal,68);
  assert.ok(Math.abs(auto.vf-61.553187)<.001);
  assert.ok(Math.abs(auto.timeMin*60-126.719677)<.001);
  const own=calc(50);
  assert.ok(Math.abs(own.vf-45.259696)<.001);
  assert.ok(Math.abs(own.timeMin*60-172.338761)<.001);
  assert.equal(own.variants.opt.label,'Заданный диск');
});

test('each calculated disc can be entered manually and carries a contact advisory if outside the guide', () => {
  const c=loadCalculator();
  for(const mode of ['cermet','circular']){
    c.app.mode=mode;
    c.get('zManualInput').value='';
    const auto=c.select('45');
    assert.equal(auto.variants.opt.label,'Расчётный диск');
    for(const v of auto.variants.list){
      c.get('zManualInput').value=v.Z; c.app.calculate();
      const own=c.app._last;
      assert.equal(own.toolParamVal,v.Z);
      assert.equal(own.vf,v.vf); assert.ok(Math.abs(own.timeMin*60-v.tSec)<1e-8);
      assert.equal(own.variants.opt.label,'Заданный диск');
      assert.equal(own.alerts.some(a=>a.type==='warning' && /контакт/.test(a.text)),v.outsideGuide);
    }
    assert.equal(auto.variants.list[2].outsideGuide,true);
  }
});

test('thick-wall tubes use the tube sheet contact geometry and round the selected Z down', () => {
  const c=loadCalculator(); const mode=c.cermetCandidates('45')[0];
  const d=c.calcDisk('circular','Углеродистая',71,true,10,315,0,{cermet:mode});
  const R=157.5, r=35.5, b=R-r+10;
  const arc=2*R*Math.acos((R*R+b*b-r*r)/(2*R*b));
  assert.ok(Math.abs(d.variants.L-arc)<1e-9);
  assert.deepEqual(Array.from(d.variants.list,v=>v.Z),[56,74,92]);
  assert.equal(d.toolParamVal,64);
  assert.equal(d.teethWall,null);
  assert.ok(Math.abs(d.timeMin-71/(.07*64*115000/(315*Math.PI)))<1e-10);
});

test('individual corrections affect only the selected quantity, including with fixed spindle speed', () => {
  const c=loadCalculator(); c.get('corrRange').value='20';
  for(const [target,vc,fz,vf] of [['fz',115,.084,351.41],['vc',138,.07,351.41],['both',138,.084,421.70]]){
    c.get('cermetCorrTarget').value=target;
    const d=c.select('45');
    assert.equal(d.vc,vc); assert.equal(d.fz,fz); assert.equal(d.vf,vf);
    assert.equal(c.app.snapshot().corrTarget,target);
  }
  c.get('cermetCorrTarget').value='vc'; c.get('rpmManualInput').value='100,25';
  const d=c.select('45'); assert.equal(d.rpm,100.25); assert.equal(d.vf,280.7);
  assert.match(d.correctionInfo,/\+0%/);
  assert.match(c.app.resultText(),/фиксированные обороты/);
});

test('input validity, time carry and unsupported wall thickness', () => {
  const c=loadCalculator();
  for(const bad of ['40,4','40x']){
    c.get('zManualInput').value=bad; assert.equal(c.select('45'),null); assert.match(c.app.emptyMessage,/целое/);
  }
  assert.equal(c.formatTime(59.6/60),'1:00');
  const mode=c.cermetCandidates('45')[0];
  assert.equal(c.calcDisk('circular','Углеродистая',71,true,3,315,0,{cermet:mode}).error,true);
});

test('TCT calculates directly and uses the carbon steel baseline', () => {
  const c = loadCalculator();
  c.app.mode = 'circular';
  const d = c.select('45');
  assert.equal(d.series, 'Carbide-Tipped');
  assert.equal(d.vc, 110);
  assert.equal(d.fz, 0.060);
  assert.equal(d.vf, 240);
  assert.ok(c.get('cermetCorrCard').classList.contains('hidden'));
});

test('HSS uses maximum speed for steel 45 and applies the correction slider', () => {
  const c = loadCalculator();
  c.app.mode = 'hss';
  c.app.isPipe = true;
  const d = c.select('45');
  assert.equal(d.toolParamVal, 56);
  assert.equal(d.vc, 65);
  assert.equal(d.fz, 0.05);
  assert.equal(d.vf, 165.2);
  c.get('corrRange').value = '10';
  c.app.calculate();
  assert.equal(c.app._last.vc, 71.5);
  assert.equal(c.app._last.fz, 0.055);
  assert.equal(c.app._last.vf, 200.2);
});
