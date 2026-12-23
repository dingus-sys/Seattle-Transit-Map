// A tap right on a vehicle badge opens the vehicle, not a place under it.
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(process.env.CANDIDATE_ROOT,'web/app.js'),'utf8');
const extract=(start,end)=>{
 const from=source.indexOf(start),to=source.indexOf(end,from+start.length);
 assert(from>=0&&to>from,'Application click fixture could not locate the handler');
 return source.slice(from,to);
};
const nearest=extract('    const nearest = (feats, pt) => {','    const pickVehicle =');
const click=extract('    map.on("click", (e) => {','      // a number on a route tag opens that route;');

function tap({inside,place=true,distance=0,station=false,cardOpens=true}) {
 const actions=[],vehicle={properties:{id:'fixture-vehicle'},geometry:{coordinates:[distance,0]}};
 let handler;
 const map={
  project:([x,y])=>({x,y}),
  on:(event,fn)=>{assert.equal(event,'click');handler=fn},
  getLayer:()=>true,getLayoutProperty:()=> 'visible',
  queryRenderedFeatures:(_,options)=>{
   if(options.layers.includes('stations')&&station)return [{properties:{id:'fixture-station'}}];
   if(options.layers.includes('poi13')&&place)return [{properties:{name:'Fixture place'}}];
   return [];
  }
 };
 const context={map,byMouse:false,selected:null,cur:null,mapPickField:null,dirActiveField:null,
  enabled:new Set(['pois']),DESTINATION_LAYER_IDS:['destinations-hit'],BASE_POI_LAYER_IDS:['poi13'],KEY_DESTINATIONS:[],
  tipHide(){},closePopup(){},showLens(){},isNarrow:()=>false,
  tagAt:()=>inside==null?null:{inside,item:{r:0}},
  vehAt:(_,radius)=>distance<=radius?[vehicle]:[],
  openVehicleFeature:feature=>{assert.equal(feature,vehicle);actions.push(cardOpens?'vehicle':'vehicle-attempt');return cardOpens},
  mapPoiFromFeature:feature=>feature||null,
  showMapPoiPopup:()=>actions.push('place'),
  selectStop:id=>{assert.equal(id,'fixture-station');actions.push('station')},
  pushAfterHitTests:()=>actions.push('continue')
 };
 vm.runInNewContext(nearest+'\n'+click+'pushAfterHitTests();\n});',context);
 assert.equal(typeof handler,'function');
 handler({point:{x:0,y:0},lngLat:{lng:0,lat:0}});
 return actions;
}

assert.deepEqual(tap({inside:false}),['vehicle'],
 'BUG_REPRODUCED: a direct badge tap between route-tag cells was handled as a place tap');
assert.deepEqual(tap({inside:true,place:false}),['continue'],'An exact route tag must keep its route handler');
assert.deepEqual(tap({inside:false,station:true}),['station'],'A direct station hit keeps precedence');
assert.deepEqual(tap({distance:16,place:false}),['continue'],'A badge beside a band must leave the band handler active');
assert.deepEqual(tap({distance:16}),['place'],'A real place with no direct badge remains tappable');
assert.deepEqual(tap({distance:7}),['vehicle'],'A returned badge exactly at the cutoff is a direct hit');
assert.deepEqual(tap({distance:7.5}),['place'],'A returned badge just outside the direct cutoff does not take the place tap');
assert.deepEqual(tap({distance:0,cardOpens:false}),['vehicle-attempt','place'],'If the direct badge card fails to open, the click falls through to the place');
console.log('REGRESSION_PASS: badge, route tag, station, band and place priorities, the 7 px cutoff, and place fallback after a failed vehicle card.');
