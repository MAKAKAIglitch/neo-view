import * as maplibregl from "https://unpkg.com/maplibre-gl@6.19.0/dist/maplibre-gl.mjs";
/* Neo View 0.3.0 — MapLibre UI with Rust API and local SQLite persistence. */
(() => {
"use strict";
let map,records=[],selected=null,currentStyle="ofm-liberty",darkMap=false,mapReady=false;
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
function initMap(){if(!maplibregl||typeof maplibregl.Map!=="function"||typeof maplibregl.NavigationControl!=="function"||typeof maplibregl.LngLatBounds!=="function")throw Error("MapLibre GL JS загружен некорректно: отсутствуют необходимые API.");const initialStyle=styles[darkMap?"carto-dark":currentStyle];map=new maplibregl.Map({container:"map",style:initialStyle.style||initialStyle.url,center:[0,20],zoom:2,attributionControl:true});map.addControl(new maplibregl.NavigationControl({showCompass:false}),"top-right");map.on("load",()=>{mapReady=true;addDataLayers();render();});map.on("error",e=>{console.warn("Map error",e.error||e);$("mapError").hidden=false;});map.on("style.load",()=>{if(mapReady){addDataLayers();render();}});}
function featureCollection(){return {type:"FeatureCollection",features:filtered().map(r=>({type:"Feature",geometry:{type:"Point",coordinates:[r.lon,r.lat]},properties:{id:r.id,kind:r.kind,identifier:r.identifier}}))};}
function addDataLayers(){if(!map)return;if(map.getSource("signals"))map.removeSource("signals");map.addSource("signals",{type:"geojson",data:featureCollection()});for(const [kind,color] of [["cell","#a66bff"],["wifi","#168477"],["bluetooth","#c17a27"]]){const id="signals-"+kind;const isCell=kind==="cell";if(map.getLayer(id))map.removeLayer(id);map.addLayer({id,type:"circle",source:"signals",filter:["==",["get","kind"],kind],paint:{"circle-radius":["interpolate",["linear"],["zoom"],2,isCell?4.5:3,12,isCell?9:7,17,isCell?13:10],"circle-color":color,"circle-opacity":isCell ? 0.96 : 0.84,"circle-stroke-width":isCell?2.2:1.5,"circle-stroke-color":"#fffaf4"}});}
if(map.getLayer("signals-heat"))map.removeLayer("signals-heat");map.addLayer({id:"signals-heat",type:"heatmap",source:"signals",layout:{visibility:$("heatToggle").checked?"visible":"none"},paint:{"heatmap-weight":1,"heatmap-intensity":["interpolate",["linear"],["zoom"],0,1,9,2],"heatmap-radius":["interpolate",["linear"],["zoom"],0,8,12,22],"heatmap-opacity":.72}});for(const layer of ["signals-cell","signals-wifi","signals-bluetooth"]){map.off("click",layer,onMapClick);map.off("mouseenter",layer,cursorOn);map.off("mouseleave",layer,cursorOff);map.on("click",layer,onMapClick);map.on("mouseenter",layer,cursorOn);map.on("mouseleave",layer,cursorOff);}}
function cursorOn(){map.getCanvas().style.cursor="pointer";}function cursorOff(){map.getCanvas().style.cursor="";}
function onMapClick(e){const f=e.features?.[0];if(!f)return;const r=records.find(x=>x.id===f.properties.id);if(!r)return;showDetails(r);new maplibregl.Popup({closeButton:true,offset:12}).setLngLat(e.lngLat).setHTML("<b>"+esc(r.kind==="cell"?"Сотовая вышка":r.kind==="wifi"?"Wi-Fi":"Bluetooth")+"</b><br>"+esc(r.identifier)).addTo(map);}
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
function render(){if(!mapReady)return;const shown=filtered();const source=map.getSource("signals");if(source)source.setData(featureCollection());$("cellsCount").textContent=records.filter(r=>!r.deleted&&r.kind==="cell").length.toLocaleString("ru-RU");$("wifiCount").textContent=records.filter(r=>!r.deleted&&r.kind==="wifi").length.toLocaleString("ru-RU");$("btCount").textContent=records.filter(r=>!r.deleted&&r.kind==="bluetooth").length.toLocaleString("ru-RU");$("recordsSummary").textContent="Показано "+shown.length.toLocaleString("ru-RU")+" · Всего "+records.filter(r=>!r.deleted).length.toLocaleString("ru-RU");$("mapSubheading").textContent=shown.length?shown.length.toLocaleString("ru-RU")+" точек на карте":"Импортируйте экспорт NeoStumbler, чтобы начать";$("recordsBody").innerHTML=shown.slice(0,600).map(r=>'<tr data-id="'+r.id+'"><td><span class="type-pill '+r.kind+'">'+(r.kind==="cell"?"Соты":r.kind==="wifi"?"Wi-Fi":"Bluetooth")+'</span></td><td>'+esc(r.identifier)+'</td><td>'+r.lat.toFixed(5)+", "+r.lon.toFixed(5)+'</td><td>'+esc(r.observed||"—")+'</td><td><button class="delete-btn" data-delete="'+r.id+'">Удалить</button></td></tr>').join("")||'<tr><td colspan="5" class="empty-row">Подходящих записей нет.</td></tr>';$("exportBtn").disabled=!shown.length;document.querySelectorAll("#recordsBody tr[data-id]").forEach(el=>el.addEventListener("click",e=>{if(e.target.closest("button"))return;const r=records.find(x=>x.id===el.dataset.id);if(r){map.flyTo({center:[r.lon,r.lat],zoom:16,duration:900});showDetails(r);}}));document.querySelectorAll("[data-delete]").forEach(b=>b.addEventListener("click",e=>{e.stopPropagation();deleteRecord(b.dataset.delete);}));if($("heatToggle").checked&&map.getLayer("signals-heat"))map.setLayoutProperty("signals-heat","visibility","visible");else if(map.getLayer("signals-heat"))map.setLayoutProperty("signals-heat","visibility","none");}
function showDetails(r){selected=r;$("details").innerHTML='<div class="detail-card"><div class="section-title">СВЕДЕНИЯ О ЗАПИСИ <span>'+esc(r.kind.toUpperCase())+'</span></div><h3>'+esc(r.identifier)+'</h3>'+Object.entries({Широта:r.lat,Долгота:r.lon,"Время наблюдения":r.observed||"—",Источник:r.source,...r.properties}).slice(0,35).map(([k,v])=>'<div class="detail-row"><small>'+esc(k)+'</small><b>'+esc(v||"—")+'</b></div>').join("")+'<div class="detail-actions"><button class="tool-btn danger" id="detailDelete">Удалить запись</button></div></div>';$("detailDelete").onclick=()=>deleteRecord(r.id);}
async function refreshRecords(){records=await api("/api/records");render();}
async function renderHistory(){
 const data=await api("/api/history");
 const imports=data.imports.map(item=>'<div class="history-item"><b>'+esc(item.name)+'</b><small>'+esc(new Date(item.created_at).toLocaleString("ru-RU"))+' · '+Number(item.count).toLocaleString("ru-RU")+' записей</small></div>');
 const events=data.events.filter(event=>event.action!=="imported").map(event=>{
  const label=event.action==="deleted"?"УДАЛЕНО":"ВОССТАНОВЛЕНО";
  const restore=event.action==="deleted"&&event.record_id?'<button class="restore-btn" data-restore="'+esc(event.record_id)+'">Восстановить</button>':"";
  return '<div class="history-item"><b>'+label+'</b><small>'+esc(new Date(event.created_at).toLocaleString("ru-RU"))+'</small><div>'+esc(event.details)+'</div>'+restore+'</div>';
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
 try{await api("/api/imports",{method:"DELETE"});records=[];selected=null;await refreshRecords();await renderHistory();$("details").innerHTML='<div class="details-empty"><b>Исследуйте карту</b></div>';setStatus("Локальная история очищена.");}
 catch(error){setStatus(error.message,true);}
}
function exportCSV(){const rows=filtered();if(!rows.length)return;const keys=["type","identifier","latitude","longitude","observed","source"];const csv=[keys.join(","),...rows.map(r=>[r.kind,r.identifier,r.lat,r.lon,r.observed,r.source].map(v=>'"'+String(v??"").replace(/"/g,'""')+'"').join(","))].join("\r\n");const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));a.download="neo-view-records.csv";a.click();URL.revokeObjectURL(a.href);}
$("fileInput").addEventListener("change",e=>{importFiles(e.target.files);e.target.value="";});const dz=$("dropzone");dz.addEventListener("dragover",e=>{e.preventDefault();dz.classList.add("drag")});dz.addEventListener("dragleave",()=>dz.classList.remove("drag"));dz.addEventListener("drop",e=>{e.preventDefault();dz.classList.remove("drag");importFiles(e.dataTransfer.files)});["cells","wifi","bt"].forEach(x=>$(x+"Toggle").addEventListener("change",render));$("searchInput").addEventListener("input",render);$("mapStyle").addEventListener("change",e=>setMapStyle(e.target.value));$("darkMapToggle").addEventListener("change",e=>setDarkMap(e.target.checked));$("heatToggle").addEventListener("change",render);$("fitBtn").onclick=()=>{const pts=filtered();if(pts.length){const bounds=new maplibregl.LngLatBounds();pts.forEach(r=>bounds.extend([r.lon,r.lat]));map.fitBounds(bounds,{padding:55,maxZoom:14,duration:1000});}};$("exportBtn").onclick=exportCSV;$("clearHistory").onclick=clearAll;$("themeBtn").onclick=()=>{document.body.classList.toggle("dark");const dark=document.body.classList.contains("dark");localStorage.setItem("neo-view-theme",dark?"dark":"light");$("themeBtn").innerHTML='<span class="material-icons-round">'+(dark?"light_mode":"dark_mode")+'</span>';};
(async()=>{
 try{
  if(localStorage.getItem("neo-view-theme")==="dark"){document.body.classList.add("dark");$("themeBtn").innerHTML='<span class="material-icons-round">light_mode</span>';}
  const savedStyle=localStorage.getItem("neo-view-map-style");if(savedStyle&&styles[savedStyle]&&savedStyle!=="carto-dark")currentStyle=savedStyle;
  const savedDarkMap=localStorage.getItem("neo-view-dark-map");darkMap=savedDarkMap===null?savedStyle==="carto-dark":savedDarkMap==="true";
  $("mapStyle").value=currentStyle;$("darkMapToggle").checked=darkMap;
  initMap();
  await Promise.all([refreshRecords(),renderHistory()]);
  if(records.length){const bounds=new maplibregl.LngLatBounds();records.forEach(r=>bounds.extend([r.lon,r.lat]));const fit=()=>map.fitBounds(bounds,{padding:55,maxZoom:13});if(map.loaded())fit();else map.once("load",fit);}
 }catch(error){setStatus("Не удалось запустить локальное ядро Rust: "+error.message,true);console.error(error);}
})();
})();