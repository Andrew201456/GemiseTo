/* Native Mapbox GL adapter for the existing GemiseTo map controller.
   The controller retains its Leaflet-coordinate convention and station logic. */
(function(){
 const ll=p=>{const x=L.latLng(p);return [x.lng,x.lat]};
 const latlng=p=>L.latLng(p.lat,p.lng);
 const zToGL=z=>z-1;
 const ms=o=>o?.animate===false||matchMedia('(prefers-reduced-motion: reduce)').matches?0:Math.round((o?.duration??.4)*1000);
 const style=theme=>'mapbox://styles/mapbox/'+(theme==='dark'?'dark-v11':'light-v11');
 function marker(p,opts){
  const element=document.createElement('div'),icon=opts.icon.options;
  element.className=(icon.className||'')+' gemise-gl-marker';
  element.style.width=icon.iconSize[0]+'px';element.style.height=icon.iconSize[1]+'px';
  if(icon.html instanceof Node)element.append(icon.html);else element.textContent=String(icon.html||'');
  if(opts.title)element.title=opts.title;
  if(opts.keyboard){element.tabIndex=0;element.setAttribute('role','button');element.setAttribute('aria-label',opts.alt||opts.title||'Πρατήριο')}
  const anchor=icon.iconAnchor?.[1]===icon.iconSize[1]?'bottom':'center';
  const native=new mapboxgl.Marker({element,anchor,rotationAlignment:'viewport',pitchAlignment:'viewport'}).setLngLat(ll(p));
  const events=new Map();let owner=null,popup=null,popupContent=null,popupOpts=null;
  const fire=(name)=>{for(const fn of events.get(name)||[])fn()};
  const m={
   getLatLng:()=>latlng(native.getLngLat()),getElement:()=>element,
   setZIndexOffset(z){element.style.zIndex=String(z);return m},
   on(name,fn){if(!events.has(name))events.set(name,[]);events.get(name).push(fn);return m},
   bindPopup(content,options){popupContent=content;popupOpts=options;return m},
   isPopupOpen:()=>Boolean(popup?.isOpen()),
   getPopup:()=>({update(){/* Mapbox observes popup contents; position is anchored to the marker. */}}),
   openPopup(){
    if(!owner||!popupContent)return m;
    owner.closePopup();
    popup=new mapboxgl.Popup({offset:48,closeButton:true,closeOnClick:false,focusAfterOpen:false,maxWidth:(popupOpts?.maxWidth||310)+'px',className:'gemise-gl-popup'})
      .setLngLat(native.getLngLat()).setDOMContent(popupContent).addTo(owner.native);
    owner.activePopup=popup;
    popup.on('close',()=>{if(owner?.activePopup===popup)owner.activePopup=null;fire('popupclose')});
    fire('popupopen');return m;
   },
   _add(map){owner=map;native.addTo(map.native);return m},
   _remove(){if(popup?.isOpen())popup.remove();native.remove();owner=null;fire('remove')},
  };
  function click(e){e.stopPropagation();if(popupContent)m.isPopupOpen()?popup.remove():m.openPopup();else fire('click')}
  element.addEventListener('click',click);element.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();click(e)}});
  m.setZIndexOffset(opts.zIndexOffset||0);return m;
 }
 function createMap(container,token,center,zoom,theme,onFailure){
  const native=new mapboxgl.Map({container,accessToken:token,style:style(theme),center:ll(center),zoom:zToGL(zoom),maxZoom:19,minZoom:2,attributionControl:true,pitchWithRotate:false,dragRotate:false,projection:'mercator',renderWorldCopies:false});
  native.touchZoomRotate.disableRotation();
  native.addControl(new mapboxgl.NavigationControl({showCompass:false}),'top-left');
  native.addControl(new mapboxgl.ScaleControl({unit:'metric'}),'bottom-left');
  const map={
   native,activePopup:null,kind:'mapbox',
   getCenter:()=>latlng(native.getCenter()),getZoom:()=>native.getZoom()+1,
   getBounds(){const b=native.getBounds();return L.latLngBounds([b.getSouth(),b.getWest()],[b.getNorth(),b.getEast()])},
   project:(p,z)=>L.CRS.EPSG3857.latLngToPoint(L.latLng(p),z),
   getBoundsZoom(bounds,inside,padding){const camera=native.cameraForBounds([ll(bounds.getSouthWest()),ll(bounds.getNorthEast())],{padding:Math.max(padding.x,padding.y)});return (camera?.zoom??native.getZoom())+1},
   fitBounds(bounds,opts={}){native.fitBounds([ll(bounds.getSouthWest()),ll(bounds.getNorthEast())],{padding:opts.padding?.[0]||0,maxZoom:zToGL(opts.maxZoom??20),duration:ms(opts)});return map},
   setView(p,z,opts={}){native.easeTo({center:ll(p),zoom:zToGL(z),duration:ms(opts)});return map},
   flyTo(p,z,opts={}){native.flyTo({center:ll(p),zoom:zToGL(z),duration:ms(opts)});return map},
   stop(){native.stop();return map},
   invalidateSize(){native.resize();return map},
   closePopup(){map.activePopup?.remove();map.activePopup=null;return map},
   on(names,fn){for(const name of names.split(' '))native.on(name,fn);return map},
   setTheme(t){if(t!==theme){theme=t;native.setStyle(style(t))}},
   remove(){map.closePopup();native.remove()},
  };
  const layers=new Set();
  const layer={getLayers:()=>[...layers],hasLayer:m=>layers.has(m),addLayer(m){if(!layers.has(m)){layers.add(m);m._add(map)}},removeLayer(m){if(layers.delete(m))m._remove()},clearLayers(){for(const m of [...layers])layer.removeLayer(m)}};
  let ready=false,failed=false,timer=null,rejectLoad;
  function fail(reason){if(failed)return;failed=true;clearTimeout(timer);if(!ready)rejectLoad(Error(reason));onFailure(map,layer)}
  const loaded=new Promise((resolve,reject)=>{
   rejectLoad=reject;
   timer=setTimeout(()=>{if(!ready)fail('Mapbox load timeout')},16000);
   native.once('load',()=>{if(failed)return;ready=true;clearTimeout(timer);resolve({map,layer})});
   native.on('error',e=>{const status=e.error?.status??e.error?.statusCode;if(status===401||status===403||(!ready&&status===404))fail('Mapbox unavailable')});
   native.getCanvas().addEventListener('webglcontextlost',()=>fail('WebGL unavailable'),{once:true});
  });
  return {map,layer,loaded};
 }
 window.GemiseMapbox={createMap,marker};
})();