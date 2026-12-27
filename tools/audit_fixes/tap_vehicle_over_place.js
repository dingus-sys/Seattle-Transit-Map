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
const click=extract('    map.on("click", (e) => {','      // a bike line squarely under the pointer');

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
 const context={map,byMouse:false,selected:null,cur:null,mapPickField:null,dirActiveField:null,panelView:'home',
  enabled:new Set(['pois']),DESTINATION_LAYER_IDS:['destinations-hit'],BASE_POI_LAYER_IDS:['poi13'],KEY_DESTINATIONS:[],
  tipHide(){},closePopup(){},showLens(){},isNarrow:()=>false,
  tagAt:()=>inside?{inside,item:{r:0}}:null,
  vehAt:(_,radius)=>distance<=radius?[vehicle]:[],
  openVehicleFeature:feature=>{assert.equal(feature,vehicle);actions.push(cardOpens?'vehicle':'vehicle-attempt');return cardOpens},
  mapPoiFromFeature:feature=>feature||null,
  showMapPoiPopup:()=>actions.push('place'),
  selectStop:id=>{assert.equal(id,'fixture-station');actions.push('station')},
  hitLayers:()=>['stops'],LINES:[{id:'fixture-route'}],selectRoute:id=>{assert.equal(id,'fixture-route');actions.push('route tag')},
  pushAfterHitTests:()=>actions.push('continue')
 };
 vm.runInNewContext(nearest+'\n'+click+'pushAfterHitTests();\n});',context);
 assert.equal(typeof handler,'function');
 handler({point:{x:0,y:0},lngLat:{lng:0,lat:0}});
 return actions;
}

assert.deepEqual(tap({inside:false}),['vehicle'],
 'BUG_REPRODUCED: a direct badge tap between route-tag cells was handled as a place tap');
assert.deepEqual(tap({inside:true}),['route tag'],'An exact route tag opens its route, even over a place and beside a badge');
assert.deepEqual(tap({inside:false,station:true}),['station'],'A direct station hit keeps precedence');
assert.deepEqual(tap({distance:16,place:false}),['continue'],'A badge beside a band must leave the band handler active');
assert.deepEqual(tap({distance:16}),['place'],'A real place with no direct badge remains tappable');
assert.deepEqual(tap({distance:8}),['vehicle'],'A badge exactly at the cutoff hovering uses is a direct hit');
assert.deepEqual(tap({distance:8.5}),['place'],'A badge just outside the cutoff does not take the place tap');
assert.deepEqual(tap({distance:0,cardOpens:false}),['vehicle-attempt','place'],'If the direct badge card fails to open, the click falls through to the place');
console.log('REGRESSION_PASS: badge, route tag, station, band and place priorities, the 8 px cutoff, and place fallback after a failed vehicle card.');
