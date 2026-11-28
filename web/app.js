import * as maplibregl from "https://unpkg.com/maplibre-gl@6.19.0/dist/maplibre-gl.mjs";
/* Neo View 0.3.0 — MapLibre UI with Rust API and local SQLite persistence. */
(() => {
"use strict";
let map,records=[],selected=null,currentStyle="ofm-liberty",darkMap=false,mapReady=false,areaSelectMode=false,areaSelection=null,areaSelectionIds=[],lastAreaDeletedBatchId=null,selectionBox=null,dragStart=null,restoreDragPan=false,measureMode=false,measurementPoints=[];
const $=id=>document.getElementById(id);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function api(url,options={}){const response=await fetch(url,options);if(!response.ok)throw Error((await response.text())||("HTTP "+response.status));if(response.status===204)return null;return response.json();}
function setStatus(message,error=false){$("importStatus").textContent=message;$("importStatus").classList.toggle("error",error);}
const styles={
 "ofm-liberty":{url:"https://tiles.openfreemap.org/styles/liberty",credit:'© <a href="https://openfreemap.org/">OpenFreeMap</a> · © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'},
 "ofm-bright":{url:"https://tiles.openfreemap.org/styles/bright",credit:'© <a href="https://openfreemap.org/">OpenFreeMap</a> · © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'},
 "ofm-positron":{url:"https://tiles.openfreemap.org/styles/positron",credit:'© <a href="https://openfreemap.org/">OpenFreeMap</a> · © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'},
 "carto-dark":{url:"https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",credit:'© <a href="https://carto.com/">CARTO</a> · © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'},
 "carto-light":{url:"https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",credit:'© <a href="https://carto.com/">CARTO</a> · © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'},
 "carto-voyager":{url:"https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json",credit:'© <a href="https://carto.com/">CARTO</a> · © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'},
 "osm":{style:{version:8,sources:{osm:{type:"raster",tiles:["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],tileSize:256,attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'}},layers:[{id:"osm",type:"raster",source:"osm"}]},credit:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'}
};
function initMap(){if(!maplibregl||typeof maplibregl.Map!=="function"||typeof maplibregl.NavigationControl!=="function"||typeof maplibregl.LngLatBounds!=="function")throw Error("MapLibre GL JS загружен некорректно: отсутствуют необходимые API.");const initialStyle=styles[darkMap?"carto-dark":currentStyle];map=new maplibregl.Map({container:"map",style:initialStyle.style||initialStyle.url,center:[0,20],zoom:2,attributionControl:true});map.addControl(new maplibregl.NavigationControl({showCompass:false}),"top-right");map.on("load",()=>{mapReady=true;addDataLayers();render();});map.on("error",e=>{console.warn("Map error",e.error||e);$("mapError").hidden=false;});map.on("style.load",()=>{if(mapReady){addDataLayers();render();}});setupAreaSelection();}
function featureCollection(){return {type:"FeatureCollection",features:filtered().map(r=>({type:"Feature",geometry:{type:"Point",coordinates:[r.lon,r.lat]},properties:{id:r.id,kind:r.kind,identifier:r.identifier}}))};}
function cellFeatureCollection(){return {type:"FeatureCollection",features:filtered().filter(r=>r.kind==="cell").map(r=>({type:"Feature",geometry:{type:"Point",coordinates:[r.lon,r.lat]},properties:{id:r.id,kind:r.kind,identifier:r.identifier}}))};}
function onCellClusterClick(event){
 const feature=event.features?.[0],clusterId=Number(feature?.properties?.cluster_id);
 if(!Number.isFinite(clusterId))return;
 const source=map.getSource("cells-clustered");
 if(!source||typeof source.getClusterExpansionZoom!=="function")return;
 source.getClusterExpansionZoom(clusterId)
  .then(zoom=>map.easeTo({center:feature.geometry.coordinates,zoom,duration:450}))
  .catch(error=>console.warn("Could not expand cell cluster",error));
}
function addDataLayers(){
 if(!map)return;
 if(map.getSource("signals"))map.removeSource("signals");
 if(map.getSource("cells-clustered"))map.removeSource("cells-clustered");
 map.addSource("signals",{type:"geojson",data:featureCollection()});
 map.addSource("cells-clustered",{type:"geojson",data:cellFeatureCollection(),cluster:true,clusterMinPoints:2,clusterMaxZoom:14,clusterRadius:80});
 syncAreaLayer();
 for(const [kind,color] of [["wifi","#168477"],["bluetooth","#c17a27"]]){
  const id="signals-"+kind;
  if(map.getLayer(id))map.removeLayer(id);
  map.addLayer({id,type:"circle",source:"signals",filter:["==",["get","kind"],kind],minzoom:9,paint:{
   "circle-radius":["interpolate",["linear"],["zoom"],2,3,12,7,17,10],
   "circle-color":color,"circle-opacity":0.84,"circle-stroke-width":1.5,"circle-stroke-color":"#fffaf4"
  }});
 }
 if(map.getLayer("cells-cluster-count"))map.removeLayer("cells-cluster-count");
 if(map.getLayer("cells-clusters"))map.removeLayer("cells-clusters");
 if(map.getLayer("cells-individual"))map.removeLayer("cells-individual");
 map.addLayer({id:"cells-clusters",type:"circle",source:"cells-clustered",filter:["has","point_count"],paint:{
  "circle-radius":["step",["get","point_count"],7,10,9,50,11,100,13],
  "circle-color":"#df4b4b","circle-opacity":0.76,"circle-stroke-color":"#171313","circle-stroke-width":1.35
 }});
 map.addLayer({id:"cells-cluster-count",type:"symbol",source:"cells-clustered",filter:["has","point_count"],layout:{
  "text-field":["get","point_count_abbreviated"],"text-font":["Open Sans Bold"],"text-size":10,"text-allow-overlap":true
 },paint:{"text-color":"#ffffff","text-halo-color":"#7f2020","text-halo-width":0.5}});
 map.addLayer({id:"cells-individual",type:"circle",source:"cells-clustered",filter:["!",["has","point_count"]],paint:{
  "circle-radius":["interpolate",["linear"],["zoom"],2,3.2,8,4.2,13,5.2,18,6.2],
  "circle-color":"#df4b4b","circle-opacity":0.72,"circle-stroke-color":"#171313","circle-stroke-width":1.2
 }});
 if(map.getLayer("signals-heat"))map.removeLayer("signals-heat");
 map.addLayer({id:"signals-heat",type:"heatmap",source:"signals",layout:{visibility:$("heatToggle").checked?"visible":"none"},paint:{
  "heatmap-weight":1,"heatmap-intensity":["interpolate",["linear"],["zoom"],0,1,9,2],
  "heatmap-radius":["interpolate",["linear"],["zoom"],0,8,12,22],"heatmap-opacity":.72
 }});
 for(const layer of ["signals-wifi","signals-bluetooth","cells-individual"]){
  map.off("click",layer,onMapClick);map.off("mouseenter",layer,cursorOn);map.off("mouseleave",layer,cursorOff);
  map.on("click",layer,onMapClick);map.on("mouseenter",layer,cursorOn);map.on("mouseleave",layer,cursorOff);
 }
 for(const layer of ["cells-clusters","cells-cluster-count"]){
  map.off("click",layer,onCellClusterClick);map.off("mouseenter",layer,cursorOn);map.off("mouseleave",layer,cursorOff);
  map.on("click",layer,onCellClusterClick);map.on("mouseenter",layer,cursorOn);map.on("mouseleave",layer,cursorOff);
 }
 syncMeasureLayer();
}
function pointInPolygon(point,ring){
 const x=point[0],y=point[1];let inside=false;
 for(let i=0,j=ring.length-1;i<ring.length;j=i++){
  const xi=ring[i][0],yi=ring[i][1],xj=ring[j][0],yj=ring[j][1];
  const crosses=((yi>y)!==(yj>y))&&(x<(xj-xi)*(y-yi)/(yj-yi)+xi);
  if(crosses)inside=!inside;
 }
 return inside;
}
function recalculateAreaIds(){
 if(!areaSelection){areaSelectionIds=[];return;}
 const ring=areaSelection.coordinates[0];
 areaSelectionIds=records.filter(record=>!record.deleted&&pointInPolygon([record.lon,record.lat],ring)).map(record=>record.id);
}
function updateAreaTools(){
 const count=areaSelectionIds.length,tooMany=count>100000;
 $("areaSelectionInfo").textContent=areaSelectMode
  ?"Режим выбора включён: зажмите левую кнопку мыши и протяните рамку по карте."
  :areaSelection
   ?"В выбранной области: "+count.toLocaleString("ru-RU")+" записей."+(tooMany?" Для группового удаления сузьте область до 100 000 записей.":"")
   :"Перетащите мышью по карте, чтобы выбрать область.";
 $("areaSelectBtn").classList.toggle("active",areaSelectMode);
 $("areaSelectBtn").setAttribute("aria-pressed",String(areaSelectMode));
 $("areaSelectBtn").innerHTML='<span class="material-icons-round">'+(areaSelectMode?"close":"crop_free")+'</span><span>'+(areaSelectMode?"Отменить выбор":"Выделить прямоугольник")+'</span>';
 $("exportAreaBtn").disabled=count===0;
 $("exportAreaGeoJsonBtn").disabled=count===0;
 $("deleteAreaBtn").disabled=count===0||tooMany;
 $("restoreAreaBtn").disabled=!lastAreaDeletedBatchId;
 $("clearAreaBtn").disabled=!areaSelection&&!areaSelectMode;
}
function syncAreaLayer(){
 if(!map)return;
 if(map.getLayer("area-selection-fill"))map.removeLayer("area-selection-fill");
 if(map.getLayer("area-selection-line"))map.removeLayer("area-selection-line");
 if(map.getSource("area-selection"))map.removeSource("area-selection");
 if(!areaSelection)return;
 map.addSource("area-selection",{type:"geojson",data:{type:"Feature",properties:{},geometry:{type:"Polygon",coordinates:areaSelection.coordinates}}});
 map.addLayer({id:"area-selection-fill",type:"fill",source:"area-selection",paint:{"fill-color":"#d38c40","fill-opacity":0.12}});
 map.addLayer({id:"area-selection-line",type:"line",source:"area-selection",paint:{"line-color":"#d38c40","line-width":2.5,"line-dasharray":[2,1]}});
}
function distanceMeters(points){
 let total=0;const radius=6371008.8;
 for(let i=1;i<points.length;i++){
  const [lon1,lat1]=points[i-1],[lon2,lat2]=points[i];
  const rad=Math.PI/180,dLat=(lat2-lat1)*rad,dLon=(lon2-lon1)*rad;
  const a=Math.sin(dLat/2)**2+Math.cos(lat1*rad)*Math.cos(lat2*rad)*Math.sin(dLon/2)**2;
  total+=2*radius*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));
 }
 return total;
}
function formatDistance(meters){
 return meters>=1000?(meters/1000).toLocaleString("ru-RU",{maximumFractionDigits:2})+" км":Math.round(meters)+" м";
}
function updateMeasureTools(){
 const count=measurementPoints.length,distance=distanceMeters(measurementPoints);
 $("measureInfo").textContent=measureMode
  ?"Режим измерения включён: кликайте по карте, чтобы добавлять точки."+(count? " Точек: "+count+".":"")
  :count>=2
   ?"Расстояние: "+formatDistance(distance)+" · Точек: "+count+"."
   :count===1
    ?"Отмечена 1 точка. Добавьте ещё одну для измерения."
    :"Включите режим и отмечайте точки на карте.";
 $("measureBtn").classList.toggle("active",measureMode);
 $("measureBtn").setAttribute("aria-pressed",String(measureMode));
 $("measureBtn").innerHTML='<span class="material-icons-round">'+(measureMode?"close":"straighten")+'</span><span>'+(measureMode?"Завершить измерение":"Измерить расстояние")+'</span>';
 $("clearMeasureBtn").disabled=count===0;
}
function syncMeasureLayer(){
 if(!map)return;
 if(map.getLayer("measure-line"))map.removeLayer("measure-line");
 if(map.getLayer("measure-points"))map.removeLayer("measure-points");
 if(map.getSource("measure"))map.removeSource("measure");
 if(!measurementPoints.length)return;
 const features=[];
 if(measurementPoints.length>=2)features.push({type:"Feature",properties:{kind:"line"},geometry:{type:"LineString",coordinates:measurementPoints}});
 measurementPoints.forEach((point,index)=>features.push({type:"Feature",properties:{kind:"point",index:index+1},geometry:{type:"Point",coordinates:point}}));
 map.addSource("measure",{type:"geojson",data:{type:"FeatureCollection",features}});
 if(measurementPoints.length>=2)map.addLayer({id:"measure-line",type:"line",source:"measure",filter:["==",["geometry-type"],"LineString"],paint:{"line-color":"#f08b35","line-width":3,"line-dasharray":[2,1]}});
 map.addLayer({id:"measure-points",type:"circle",source:"measure",filter:["==",["geometry-type"],"Point"],paint:{"circle-radius":6,"circle-color":"#f08b35","circle-stroke-width":2,"circle-stroke-color":"#fff"}});
}
function onMeasureClick(event){
 if(!measureMode)return;
 measurementPoints.push([event.lngLat.lng,event.lngLat.lat]);
 syncMeasureLayer();updateMeasureTools();
}
function toggleMeasureMode(){
 if(dragStart){dragStart=null;if(restoreDragPan)map.dragPan.enable();restoreDragPan=false;if(selectionBox)selectionBox.hidden=true;}
 if(areaSelectMode){areaSelectMode=false;updateAreaTools();}
 measureMode=!measureMode;
 map.getCanvas().style.cursor=measureMode?"crosshair":"";
 updateMeasureTools();
}
function clearMeasurement(){
 measurementPoints=[];syncMeasureLayer();updateMeasureTools();
}
function updateSelectionBox(x1,y1,x2,y2){
 if(!selectionBox)return;
 const left=Math.min(x1,x2),top=Math.min(y1,y2);
 selectionBox.style.left=left+"px";selectionBox.style.top=top+"px";
 selectionBox.style.width=Math.abs(x2-x1)+"px";selectionBox.style.height=Math.abs(y2-y1)+"px";
}
function mapPointFromMouseEvent(event){
 const rect=map.getContainer().getBoundingClientRect();
 return {
  x:Math.max(0,Math.min(rect.width,event.clientX-rect.left)),
  y:Math.max(0,Math.min(rect.height,event.clientY-rect.top))
 };
}
function updateAreaDrag(event){
 if(!dragStart||!selectionBox)return;
 const point=mapPointFromMouseEvent(event);
 updateSelectionBox(dragStart.x,dragStart.y,point.x,point.y);
}
function setupAreaSelection(){
 selectionBox=document.createElement("div");
 selectionBox.className="area-selection-box";
 selectionBox.hidden=true;
 map.getContainer().appendChild(selectionBox);
 map.on("mousedown",event=>{
  if(!areaSelectMode||event.originalEvent?.button!==0)return;
  event.preventDefault();
  dragStart=mapPointFromMouseEvent(event.originalEvent);
  restoreDragPan=map.dragPan.isEnabled();
  map.dragPan.disable();
  selectionBox.hidden=false;
  updateSelectionBox(dragStart.x,dragStart.y,dragStart.x,dragStart.y);
 });
 document.addEventListener("mousemove",updateAreaDrag);
 document.addEventListener("mouseup",finishAreaSelection);
 map.on("click",onMeasureClick);
}
function finishAreaSelection(event){
 if(!dragStart)return;
 const start=dragStart;
 const end=mapPointFromMouseEvent(event);
 dragStart=null;
 if(restoreDragPan)map.dragPan.enable();
 restoreDragPan=false;
 if(selectionBox)selectionBox.hidden=true;
 areaSelectMode=false;
 map.getCanvas().style.cursor=measureMode?"crosshair":"";
 if(Math.abs(end.x-start.x)<8||Math.abs(end.y-start.y)<8){updateAreaTools();return;}
 const left=Math.min(start.x,end.x),right=Math.max(start.x,end.x);
 const top=Math.min(start.y,end.y),bottom=Math.max(start.y,end.y);
 const ring=[
  map.unproject([left,top]),map.unproject([right,top]),
  map.unproject([right,bottom]),map.unproject([left,bottom])
 ].map(point=>[point.lng,point.lat]);
 ring.push(ring[0]);
 areaSelection={coordinates:[ring]};
 recalculateAreaIds();
 syncAreaLayer();
 updateAreaTools();
}
function toggleAreaSelect(){
 if(dragStart){
  dragStart=null;if(restoreDragPan)map.dragPan.enable();restoreDragPan=false;
  if(selectionBox)selectionBox.hidden=true;
 }
 if(measureMode){measureMode=false;updateMeasureTools();}
 areaSelectMode=!areaSelectMode;
 map.getCanvas().style.cursor=areaSelectMode?"crosshair":"";
 updateAreaTools();
}
function clearAreaSelection(){
 areaSelectMode=false;dragStart=null;restoreDragPan=false;
 if(selectionBox)selectionBox.hidden=true;
 map.dragPan.enable();map.getCanvas().style.cursor=measureMode?"crosshair":"";
 areaSelection=null;areaSelectionIds=[];
 syncAreaLayer();updateAreaTools();
}
function cursorOn(){map.getCanvas().style.cursor=(areaSelectMode||measureMode)?"crosshair":"pointer";}function cursorOff(){map.getCanvas().style.cursor=(areaSelectMode||measureMode)?"crosshair":"";}
function onMapClick(e){if(areaSelectMode||measureMode)return;const f=e.features?.[0];if(!f)return;const r=records.find(x=>x.id===f.properties.id);if(!r)return;showDetails(r);new maplibregl.Popup({closeButton:true,offset:12}).setLngLat(e.lngLat).setHTML("<b>"+esc(r.kind==="cell"?"Сотовая вышка":r.kind==="wifi"?"Wi-Fi":"Bluetooth")+"</b><br>"+esc(r.identifier)).addTo(map);}
function applyMapStyle(){if(!map)return;const style=styles[darkMap?"carto-dark":currentStyle];$("mapError").hidden=true;map.setStyle(style.style||style.url);}
function setDarkMap(enabled){darkMap=Boolean(enabled);$("darkMapToggle").checked=darkMap;localStorage.setItem("neo-view-dark-map",darkMap?"true":"false");applyMapStyle();}
function setMapStyle(name){if(name==="carto-dark"){setDarkMap(true);$("mapStyle").value=currentStyle;return;}if(!styles[name]||!map)return;currentStyle=name;localStorage.setItem("neo-view-map-style",name);if(!darkMap)applyMapStyle();}
async function importFiles(files){
 const selectedFiles=Array.from(files||[]);if(!selectedFiles.length)return;
 const form=new FormData();selectedFiles.forEach(file=>form.append("files",file,file.name));
 try{
  setStatus("Rust обрабатывает "+selectedFiles.length+" файл(а/ов)…");
  const result=await api("/api/import",{method:"POST",body:form});
  await refreshRecords();await renderHistory();
  setStatus("Импортировано "+result.total_records.toLocaleString("ru-RU")+" записей из "+result.imported.length+" файла(ов).");
  const points=filtered();if(points.length){const bounds=new maplibregl.LngLatBounds();points.forEach(r=>bounds.extend([r.lon,r.lat]));map.fitBounds(bounds,{padding:55,maxZoom:14,duration:900});}
 }catch(error){setStatus(error.message,true);}finally{$("fileInput").value="";}
}
function filtered(){const q=$("searchInput").value.toLowerCase().trim();return records.filter(r=>{const toggleId=({cell:"cellsToggle",wifi:"wifiToggle",bluetooth:"btToggle"})[r.kind];return !r.deleted&&Boolean(toggleId&&$(toggleId)?.checked)&&(!q||[r.identifier,r.kind,r.observed,JSON.stringify(r.properties)].join(" ").toLowerCase().includes(q));});}
function render(){if(!mapReady)return;const shown=filtered();const source=map.getSource("signals");if(source)source.setData(featureCollection());const cellSource=map.getSource("cells-clustered");if(cellSource)cellSource.setData(cellFeatureCollection());$("cellsCount").textContent=records.filter(r=>!r.deleted&&r.kind==="cell").length.toLocaleString("ru-RU");$("wifiCount").textContent=records.filter(r=>!r.deleted&&r.kind==="wifi").length.toLocaleString("ru-RU");$("btCount").textContent=records.filter(r=>!r.deleted&&r.kind==="bluetooth").length.toLocaleString("ru-RU");$("recordsSummary").textContent="Показано "+shown.length.toLocaleString("ru-RU")+" · Всего "+records.filter(r=>!r.deleted).length.toLocaleString("ru-RU");$("mapSubheading").textContent=shown.length?shown.length.toLocaleString("ru-RU")+" точек на карте":"Импортируйте экспорт NeoStumbler, чтобы начать";$("recordsBody").innerHTML=shown.slice(0,600).map(r=>'<tr data-id="'+r.id+'"><td><span class="type-pill '+r.kind+'">'+(r.kind==="cell"?"Соты":r.kind==="wifi"?"Wi-Fi":"Bluetooth")+'</span></td><td>'+esc(r.identifier)+'</td><td>'+r.lat.toFixed(5)+", "+r.lon.toFixed(5)+'</td><td>'+esc(r.observed||"—")+'</td><td><button class="delete-btn" data-delete="'+r.id+'">Удалить</button></td></tr>').join("")||'<tr><td colspan="5" class="empty-row">Подходящих записей нет.</td></tr>';$("exportBtn").disabled=!shown.length;document.querySelectorAll("#recordsBody tr[data-id]").forEach(el=>el.addEventListener("click",e=>{if(e.target.closest("button"))return;const r=records.find(x=>x.id===el.dataset.id);if(r){map.flyTo({center:[r.lon,r.lat],zoom:16,duration:900});showDetails(r);}}));document.querySelectorAll("[data-delete]").forEach(b=>b.addEventListener("click",e=>{e.stopPropagation();deleteRecord(b.dataset.delete);}));if($("heatToggle").checked&&map.getLayer("signals-heat"))map.setLayoutProperty("signals-heat","visibility","visible");else if(map.getLayer("signals-heat"))map.setLayoutProperty("signals-heat","visibility","none");}
function showDetails(r){selected=r;$("details").innerHTML='<div class="detail-card"><div class="section-title">СВЕДЕНИЯ О ЗАПИСИ <span>'+esc(r.kind.toUpperCase())+'</span></div><h3>'+esc(r.identifier)+'</h3>'+Object.entries({Широта:r.lat,Долгота:r.lon,"Время наблюдения":r.observed||"—",Источник:r.source,...r.properties}).slice(0,35).map(([k,v])=>'<div class="detail-row"><small>'+esc(k)+'</small><b>'+esc(v||"—")+'</b></div>').join("")+'<div class="detail-actions"><button class="tool-btn danger" id="detailDelete">Удалить запись</button></div></div>';$("detailDelete").onclick=()=>deleteRecord(r.id);}
async function refreshRecords(){records=await api("/api/records");recalculateAreaIds();render();updateAreaTools();}
async function renderHistory(){
 const data=await api("/api/history");
 const imports=data.imports.map(item=>'<div class="history-item"><b>'+esc(item.name)+'</b><small>'+esc(new Date(item.created_at).toLocaleString("ru-RU"))+' · '+Number(item.count).toLocaleString("ru-RU")+' записей</small></div>');
 const events=data.events.filter(event=>event.action!=="imported").map(event=>{
  const label=event.action==="deleted"?"УДАЛЕНО":"ВОССТАНОВЛЕНО";
  const restore=event.action==="deleted"&&event.record_id?'<button class="restore-btn" data-restore="'+esc(event.record_id)+'">Восстановить</button>':"";
  const details=event.details.startsWith("area-batch:")?event.details.slice(event.details.indexOf(" | ")+3):event.details;
  return '<div class="history-item"><b>'+label+'</b><small>'+esc(new Date(event.created_at).toLocaleString("ru-RU"))+'</small><div>'+esc(details)+'</div>'+restore+'</div>';
 });
 $("historyList").innerHTML=[...imports,...events].join("")||'<div class="empty-small">Пока нет импортов</div>';
 document.querySelectorAll("[data-restore]").forEach(button=>button.addEventListener("click",()=>restoreRecord(button.dataset.restore)));
}
async function deleteRecord(id){
 const record=records.find(item=>item.id===id);if(!record||!confirm("Удалить запись? Её можно будет восстановить из истории."))return;
 try{await api("/api/records/"+encodeURIComponent(id),{method:"DELETE"});if(selected?.id===id)$("details").innerHTML='<div class="details-empty"><b>Запись удалена</b><p>Её можно восстановить из истории.</p></div>';selected=null;await refreshRecords();await renderHistory();}
 catch(error){setStatus(error.message,true);}
}
async function restoreRecord(id){
 try{await api("/api/records/"+encodeURIComponent(id)+"/restore",{method:"POST"});await refreshRecords();await renderHistory();setStatus("Запись восстановлена.");}
 catch(error){setStatus(error.message,true);}
}
async function clearAll(){
 if(!confirm("Удалить все импортированные наборы, записи и историю с этого ПК?"))return;
 try{await api("/api/imports",{method:"DELETE"});records=[];selected=null;lastAreaDeletedBatchId=null;localStorage.removeItem("neo-view-last-area-batch");areaSelection=null;areaSelectionIds=[];syncAreaLayer();await refreshRecords();await renderHistory();updateAreaTools();$("details").innerHTML='<div class="details-empty"><b>Исследуйте карту</b></div>';setStatus("Локальная история очищена.");}
 catch(error){setStatus(error.message,true);}
}
function downloadRecordsCSV(rows,filename){
 if(!rows.length)return;
 const keys=["type","identifier","latitude","longitude","observed","source","properties"];
 const quote=value=>'"'+String(value??"").replace(/"/g,'""')+'"';
 const csv="\uFEFF"+[keys.join(","),...rows.map(r=>[r.kind,r.identifier,r.lat,r.lon,r.observed,r.source,JSON.stringify(r.properties??{})].map(quote).join(","))].join("\r\n");
 const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
 const link=document.createElement("a");link.href=url;link.download=filename;
 document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function exportCSV(){downloadRecordsCSV(filtered(),"neo-view-records.csv");}
function exportAreaCSV(){
 const selected=new Set(areaSelectionIds);
 const rows=records.filter(record=>selected.has(record.id)&&!record.deleted);
 downloadRecordsCSV(rows,"neo-view-area.csv");
}
function exportAreaGeoJSON(){
 const selected=new Set(areaSelectionIds);
 const features=records.filter(record=>selected.has(record.id)&&!record.deleted).map(record=>({
  type:"Feature",id:record.id,
  geometry:{type:"Point",coordinates:[record.lon,record.lat]},
  properties:{...((record.properties&&typeof record.properties==="object"&&!Array.isArray(record.properties))?record.properties:{}),kind:record.kind,identifier:record.identifier,observed:record.observed,source:record.source}
 }));
 if(!features.length)return;
 const content=JSON.stringify({type:"FeatureCollection",name:"Neo View area export",features},null,2);
 const url=URL.createObjectURL(new Blob([content],{type:"application/geo+json;charset=utf-8"}));
 const link=document.createElement("a");link.href=url;link.download="neo-view-area.geojson";
 document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function deleteAreaRecords(){
 const ids=[...areaSelectionIds],polygon=areaSelection?.coordinates?.[0];
 if(!ids.length||!polygon?.length)return;
 if(!confirm("Удалить "+ids.length.toLocaleString("ru-RU")+" записей внутри выделенной области? Их можно будет восстановить даже после перезагрузки страницы."))return;
 try{
  const result=await api("/api/records/bulk-delete",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({polygon})});
  lastAreaDeletedBatchId=result.batch_id||null;
  if(lastAreaDeletedBatchId)localStorage.setItem("neo-view-last-area-batch",lastAreaDeletedBatchId);
  else localStorage.removeItem("neo-view-last-area-batch");
  await refreshRecords();await renderHistory();
  const mismatch=result.affected!==ids.length;
  setStatus("Удалено "+result.affected.toLocaleString("ru-RU")+" из "+ids.length.toLocaleString("ru-RU")+" записей области."+(mismatch?" Количество на сервере и карте различалось.":"")+" Последнюю групповую операцию можно восстановить.",mismatch);
 }catch(error){setStatus(error.message,true);}
}
async function restoreAreaRecords(){
 const batchId=lastAreaDeletedBatchId;if(!batchId)return;
 try{
  const result=await api("/api/records/bulk-restore",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({batch_id:batchId})});
  lastAreaDeletedBatchId=null;localStorage.removeItem("neo-view-last-area-batch");
  await refreshRecords();await renderHistory();
  setStatus("Восстановлено "+result.affected.toLocaleString("ru-RU")+" записей.",false);
 }catch(error){setStatus(error.message,true);}
}
$("fileInput").addEventListener("change",e=>{importFiles(e.target.files);e.target.value="";});$("areaSelectBtn").addEventListener("click",toggleAreaSelect);$("measureBtn").addEventListener("click",toggleMeasureMode);$("clearMeasureBtn").addEventListener("click",clearMeasurement);$("exportAreaBtn").addEventListener("click",exportAreaCSV);$("exportAreaGeoJsonBtn").addEventListener("click",exportAreaGeoJSON);$("deleteAreaBtn").addEventListener("click",deleteAreaRecords);$("restoreAreaBtn").addEventListener("click",restoreAreaRecords);$("clearAreaBtn").addEventListener("click",clearAreaSelection);const dz=$("dropzone");dz.addEventListener("dragover",e=>{e.preventDefault();dz.classList.add("drag")});dz.addEventListener("dragleave",()=>dz.classList.remove("drag"));dz.addEventListener("drop",e=>{e.preventDefault();dz.classList.remove("drag");importFiles(e.dataTransfer.files)});["cells","wifi","bt"].forEach(x=>$(x+"Toggle").addEventListener("change",render));$("searchInput").addEventListener("input",render);$("mapStyle").addEventListener("change",e=>setMapStyle(e.target.value));$("darkMapToggle").addEventListener("change",e=>setDarkMap(e.target.checked));$("heatToggle").addEventListener("change",render);$("fitBtn").onclick=()=>{const pts=filtered();if(pts.length){const bounds=new maplibregl.LngLatBounds();pts.forEach(r=>bounds.extend([r.lon,r.lat]));map.fitBounds(bounds,{padding:55,maxZoom:14,duration:1000});}};$("exportBtn").onclick=exportCSV;$("clearHistory").onclick=clearAll;$("themeBtn").onclick=()=>{document.body.classList.toggle("dark");const dark=document.body.classList.contains("dark");localStorage.setItem("neo-view-theme",dark?"dark":"light");$("themeBtn").innerHTML='<span class="material-icons-round">'+(dark?"dark_mode":"light_mode")+'</span>';};
(async()=>{
 try{
  if(localStorage.getItem("neo-view-theme")==="dark"){document.body.classList.add("dark");$("themeBtn").innerHTML='<span class="material-icons-round">dark_mode</span>';}
  lastAreaDeletedBatchId=localStorage.getItem("neo-view-last-area-batch")||null;
  const savedStyle=localStorage.getItem("neo-view-map-style");if(savedStyle&&styles[savedStyle]&&savedStyle!=="carto-dark")currentStyle=savedStyle;
  const savedDarkMap=localStorage.getItem("neo-view-dark-map");darkMap=savedDarkMap===null?savedStyle==="carto-dark":savedDarkMap==="true";
  $("mapStyle").value=currentStyle;$("darkMapToggle").checked=darkMap;
  initMap();
  updateAreaTools();updateMeasureTools();
  await Promise.all([refreshRecords(),renderHistory()]);
  if(records.length){const bounds=new maplibregl.LngLatBounds();records.forEach(r=>bounds.extend([r.lon,r.lat]));const fit=()=>map.fitBounds(bounds,{padding:55,maxZoom:13});if(map.loaded())fit();else map.once("load",fit);}
 }catch(error){setStatus("Не удалось запустить локальное ядро Rust: "+error.message,true);console.error(error);}
})();
})();