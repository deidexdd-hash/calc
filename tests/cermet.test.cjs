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
  const api=vm.runInContext('({app, materialList, CERMET_ROWS, cermetCandidates, cermetValues, calcDisk, addCermetMaterials})',ctx);
  api.addCermetMaterials();
  const app=api.app;
  app.mode='circular'; app.isPipe=false;
  app.render = d => { app.lastRendered=d; };
  app.showEmpty = msg => { app._last=null; app.emptyMessage=msg; };
  get('sizeInput').value='100'; get('wallInput').value='10'; get('bladeDiaInput').value='350';
  get('zManualInput').value=''; get('rpmManualInput').value=''; get('corrRange').value='0';
  get('diskToolSelect').value='cermet';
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
  c.get('diskToolSelect').value='tct'; c.app.calculate();
  assert.ok(c.app._last); assert.match(c.app._last.sourceInfo,/базовые режимы/);
});

test('manual correction changes the two starting parameters and manually specified RPM controls feed', () => {
  const c=loadCalculator(); c.get('corrRange').value='10';
  let d=c.select('45'); assert.equal(d.vc,127); assert.equal(d.fz,.077); assert.equal(d.rpm,115.05);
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
      assert.ok(Math.abs(d.vf-d.fz*d.rpm*d.toolParamVal)<0.01,`row ${row.row}, ${variant} feed`);
      assert.ok(Math.abs(d.timeMin-100/d.vf)<1e-10,`row ${row.row}, ${variant} time`);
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
