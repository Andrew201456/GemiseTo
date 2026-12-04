const fuels={"95":{fuel:"petrol_95_e5"},"98":{fuel:"petrol_98_e5"},"diesel":{fuelFamily:"diesel"},"lpg":{fuelFamily:"lpg"}};
const json=(data,status=200,cache="no-store")=>Response.json(data,{status,headers:{"Cache-Control":cache,"X-Content-Type-Options":"nosniff"}});
const visibleFuelTypes=["95","98","100","diesel","premiumdiesel","lpg"];
/* Small Patras-only pilot using the documented Pumperly integration API.
 * No direct FuelGR scraper, geographic sweeps or persistent database imports.
 * Set PUMPERLY_ENABLED=0 to disable this pilot.
 */
const pumperlyCodes={"95":"E5","98_100":"E5_98","diesel":"B7","lpg":"LPG"};
const pumperlyTTL=3600;
const pumperlyPending=new Map();
const patrasCenter={lat:38.2466,lon:21.7346};
function patrasDistance(lat,lon){
 const rad=Math.PI/180,dlat=(lat-patrasCenter.lat)*rad,dlon=(lon-patrasCenter.lon)*rad;
 const a=Math.sin(dlat/2)**2+Math.cos(lat*rad)*Math.cos(patrasCenter.lat*rad)*Math.sin(dlon/2)**2;
 return 6371*2*Math.asin(Math.sqrt(Math.min(1,a)));
}
function parsePumperly(d,fuel,now=Date.now()){
 if(d?.type!=="FeatureCollection"||!Array.isArray(d.features)||d.features.length>300)return null;
 const rows=new Map();
 for(const f of d.features){
  const p=f?.properties,c=f?.geometry?.coordinates;
  if(f?.type!=="Feature"||f.geometry?.type!=="Point"||!Array.isArray(c)||c.length<2||p?.country!=="GR"||p.fuelType!==pumperlyCodes[fuel]||p.currency!=="EUR")continue;
  const [lon,lat]=c,amount=p.price,stamp=Date.parse(p.reportedAt);
  if(!Number.isFinite(lat)||!Number.isFinite(lon)||patrasDistance(lat,lon)>8||!Number.isFinite(amount)||amount<.1||amount>5||!Number.isFinite(stamp)||stamp>now+300000||typeof p.id!=="string"||!p.id.trim())continue;
  const id="pumperly-"+p.id,observedAt=new Date(stamp).toISOString();
  const old=rows.get(id);if(old&&Date.parse(old.prices[fuel].observedAt)>=stamp)continue;
  rows.set(id,{id,name:String(p.brand||p.name||"Πρατήριο").slice(0,200),street:String(p.address||"").slice(0,300),city:String(p.city||"").slice(0,100),lat,lon,prices:{[fuel]:{amount,updatedAt:null,observedAt,source:"Pumperly",sourceUrl:"https://pumperly.com"}}});
 }
 if(!rows.size)return null;
 // An old upstream confirmation must never be treated as a fresh declaration.
 const all=[...rows.values()],fresh=all.filter(st=>now-Date.parse(st.prices[fuel].observedAt)<=86400000);
 const stations=fresh.length?fresh:all;
 const capturedAt=new Date(Math.min(...stations.map(st=>Date.parse(st.prices[fuel].observedAt)))).toISOString();
 return {mode:"api",source:"Pumperly",sourceUrl:"https://pumperly.com",city:"Πάτρα (πιλοτικά, έως 8 km)",capturedAt,declarationDatesVerified:false,partial:true,stale:!fresh.length,stations};
}
async function pumperlySnapshot(request,env,ctx,fuel){
 if(env.PUMPERLY_ENABLED==="0"||!Object.hasOwn(pumperlyCodes,fuel))return null;
 const key=new Request(new URL(request.url).origin+"/api/_pumperly_patra_v2?fuel="+fuel),cache=caches.default;
 try{const hit=await cache.match(key);if(hit){const d=await hit.json();return d?.stations?.length?{...d,stale:Date.now()-Date.parse(d.capturedAt)>86400000}:null}}catch{}
 if(pumperlyPending.has(fuel))return pumperlyPending.get(fuel);
 const task=(async()=>{
  let result=null;
  try{
   // One city-sized bounding-box query, not a grid or a national download.
   const q=new URLSearchParams({bbox:"21.64,38.17,21.83,38.32",fuel:pumperlyCodes[fuel]});
   const res=await fetch("https://pumperly.com/api/stations?"+q,{headers:{Accept:"application/geo+json, application/json"},signal:AbortSignal.timeout(4500)});
   if(res.ok)result=parsePumperly(await res.json(),fuel);
   // Preserve the previous integration if this documented endpoint is unavailable.
   if(!result&&res.status!==429&&res.status!==403&&res.status!==401){
    const nearest=new URLSearchParams({lat:String(patrasCenter.lat),lon:String(patrasCenter.lon),radius_km:"8",fuel:pumperlyCodes[fuel],limit:"50"});
    const old=await fetch("https://pumperly.com/api/stations/nearest?"+nearest,{headers:{Accept:"application/geo+json, application/json"},signal:AbortSignal.timeout(3000)});
    if(old.ok)result=parsePumperly(await old.json(),fuel);
   }
  }catch{}
  // Cache negative responses too; prevent repeated requests if unavailable.
  try{ctx.waitUntil(cache.put(key,json(result||{stations:[]},200,"public, max-age="+(result?pumperlyTTL:600))).catch(()=>{}))}catch{}
  return result;
 })().finally(()=>pumperlyPending.delete(fuel));
 pumperlyPending.set(fuel,task);return task;
}

function availableFuelTypes(snapshot){
 const rows=Array.isArray(snapshot?.stations)?snapshot.stations:[];
 return visibleFuelTypes.filter(fuel=>rows.some(s=>{const amount=s.prices?.[fuel]?.amount;return typeof amount==="number"&&Number.isFinite(amount)&&amount>0}));
}
const fourrealFuels=["95","diesel","lpg"];
const fourrealURL="https://raw.githubusercontent.com/Andrew201456/kafsima/main/public/achaia-4real.json";
function validFourreal(d){
 const time=Date.parse(d?.capturedAt);
 return d?.mode==="api"&&d.source==="4real.gr"&&d.city==="Αχαΐα"&&d.declarationDatesVerified===false&&Number.isFinite(time)&&time<=Date.now()+600000&&Array.isArray(d.stations)&&d.stations.length>=20&&d.stations.length<=350&&d.stations.every(st=>typeof st.id==="string"&&typeof st.name==="string"&&typeof st.street==="string"&&st.prices&&Object.entries(st.prices).every(([f,p])=>fourrealFuels.includes(f)&&typeof p.amount==="number"&&p.amount>=.1&&p.amount<=5&&p.updatedAt===null));
}
async function fourrealSnapshot(request,env,ctx){
 const origin=new URL(request.url).origin;
 const key=new Request(origin+"/api/_fourreal_cache_v2");
 const cache=caches.default;
 try{const hit=await cache.match(key);if(hit){const d=await hit.json();if(validFourreal(d))return d}}catch{}
 let best=null;
 try{
  const res=await fetch(fourrealURL,{signal:AbortSignal.timeout(3500),cf:{cacheEverything:true,cacheTtl:300},headers:{Accept:"application/json"}});
  if(res.ok){const d=await res.json();if(validFourreal(d))best=d}
 }catch{}
 try{
  const res=await env.ASSETS.fetch(new Request(origin+"/achaia-4real.json"));
  if(res.ok){const d=await res.json();if(validFourreal(d)&&(!best||Date.parse(d.capturedAt)>Date.parse(best.capturedAt)))best=d}
 }catch{}
 if(best)ctx.waitUntil(cache.put(key,json(best,200,"public, max-age=300")).catch(()=>{}));
 return best;
}
async function fuelCatalog(request,env,ctx){
 const origin=new URL(request.url).origin;
 const [live,premium]=await Promise.all([fourrealSnapshot(request,env,ctx),pumperlySnapshot(request,env,ctx,"98_100")]);
 const liveTypes=[...availableFuelTypes(live),...availableFuelTypes(premium)];
 for(const path of ["/patra-live.json","/patra.json"]){
  try{
   const response=await env.ASSETS.fetch(new Request(origin+path));
   if(!response.ok)continue;
   const snapshot=await response.json();
   if(path==="/patra-live.json"&&(snapshot.mode!=="api"||snapshot.source!=="FuelMap (εγκεκριμένη ροή)"||!Number.isFinite(Date.parse(snapshot.capturedAt))))continue;
   const available=availableFuelTypes(snapshot);
   if(path==="/patra.json"&&env.PETROMAP_API_KEY&&!available.includes("98")){
    // Existing provider request uses the normal cache. Do not invent a grade.
    try{
     const result=await handle(new Request(origin+"/api/prices?fuel=98"),env,ctx);
     if(result.ok){const payload=await result.json();if(availableFuelTypes(payload).includes("98"))available.push("98")}
    }catch{}
   }
   if(available.length||liveTypes.length)return json({fuels:visibleFuelTypes.filter(k=>available.includes(k)||liveTypes.includes(k))},200,"public, max-age=300");
  }catch{}
 }
 if(liveTypes.length)return json({fuels:liveTypes},200,"public, max-age=300");
 return json({error:"Δεν υπάρχουν διαθέσιμες κατηγορίες."},503);
}

/* Manual, bounded FuelDaddy compatibility probe. Not a price feed.
 * Never repeat a failed or limited request, never import raw responses.
 */
const fuelDaddyCodes={"95":"unleaded95","98":"unleaded98","100":"unleaded100","diesel":"diesel","premiumdiesel":"dieselextra","lpg":"autogaslpg"};
const fuelDaddyProbePending=new Map();
const fuelDaddyProbeTTL=6*60*60; // Six-hour cache per fuel and cache location; reuse existing cache keys.
// Normalize provider display strings without guessing a missing price.
function fuelDaddyText(value){
 return String(value??"").replace(/<[^>]*>/g,"").replace(/&(?:nbsp|#160|#8239);/gi," ").replace(/&(?:euro|#8364|#x20ac);/gi,"€").trim();
}
function fuelDaddyAmount(value){
 const v=fuelDaddyText(value).replace(/[\s\u00a0\u202f]/g,"").replace(/^(?:€|EUR)/i,"").replace(/(?:€|EUR)(?:\/L)?$/i,"").replace(/,/g,".");
 if(!/^\d{1,2}(?:\.\d{1,3})?$/.test(v))return null;
 const n=Number(v);return Number.isFinite(n)&&n>=.1&&n<=5?n:null;
}
function fuelDaddyGrade(value){
 const k=fuelDaddyText(value).normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9\u0370-\u03ff]/g,"");
 // Numeric codes confirmed by live Patras requests: 2=100, 4=diesel, 10=extra diesel, 6=LPG.
 const known={2:"100",4:"diesel",10:"premiumdiesel",6:"lpg",unleaded95:"95",95:"95",unleaded98:"98",98:"98",unleaded100:"100",100:"100",diesel:"diesel",dieselextra:"premiumdiesel",premiumdiesel:"premiumdiesel",extradiesel:"premiumdiesel",dieselpremium:"premiumdiesel",autogaslpg:"lpg",autogas:"lpg",lpg:"lpg",dieselκίνησης:"diesel",πετρελαιοκινησης:"diesel",υγραεριοκινησης:"lpg",υγραεριο:"lpg"};
 if(known[k])return known[k];
 if(/(?:heating|θερμανσ|kerosene|cng|lng|unleadedplus|super)/.test(k))return "other";
 if(/diesel|πετρελαιο/.test(k))return /premium|extra|ενισχυμεν/.test(k)?"premiumdiesel":"diesel";
 if(/autogas|lpg|υγραερι/.test(k))return "lpg";
 const octane=k.match(/(95|98|100)/g);
 if(octane?.length===1&&/unleaded|petrol|gasoline|αμολυβδ|βενζιν|octane|οκταν|ron/.test(k))return octane[0];
 return null;
}
function fuelDaddyRating(p){
 if(p.AverageRating==null||p.TotalRatings==null)return null;
 const a=fuelDaddyText(p.AverageRating),n=fuelDaddyText(p.TotalRatings);
 if(!/^\d(?:[.,]\d+)?$/.test(a)||!/^\d+$/.test(n))return null;
 const average=Number(a.replace(",",".")),count=Number(n);
 return Number.isFinite(average)&&average>0&&average<=5&&Number.isSafeInteger(count)&&count>0?{average,count}:null;
}
function fuelDaddyStationLink(p){
 const raw=String(p.InternalUrl||"").trim();if(!raw||raw.length>500)return null;
 try{const u=new URL(raw,"https://www.fueldaddy.gr/");if(u.protocol!=="https:"||!["www.fueldaddy.gr","fueldaddy.gr"].includes(u.hostname)||u.port||u.username||u.password||u.pathname==="/"||/^\/(?:en\/|el\/)?(?:api|map|account|login|home)(?:\/|$)/i.test(u.pathname))return null;u.search="";u.hash="";return u.href}catch{return null}
}
function fuelDaddyProbeResult(content,fuel="95"){
 if(!Object.hasOwn(fuelDaddyCodes,fuel)||!content||typeof content!=="object")return {ok:false,status:"invalid-response"};
 if(content.ShowLimitReachedPopUp===true||content.ShowLimitReachedPopUp==="true")return {ok:false,status:"provider-limit"};
 if(content.IsCluster===true||content.IsCluster==="true")return {ok:false,status:"clustered-response"};
 if(!Array.isArray(content.GasStationMapClusters))return {ok:false,status:"unknown-schema"};
 const rows=content.GasStationMapClusters;
 if(rows.length>500)return {ok:false,status:"unexpected-size"};
 const capturedAt=new Date().toISOString(),byId=new Map(),stats={invalidLocation:0,missingId:0,missingPrice:0,invalidCurrency:0,wrongGrade:0,unknownGrade:0,duplicates:0,conflictingPrices:0};
 const grades=new Map(),brands=new Map(),conflicts=new Set();
 for(const p of rows){
  if(!p||typeof p!=="object")continue;
  const id=typeof p.GasStationGid==="string"||typeof p.GasStationGid==="number"?String(p.GasStationGid).trim():"";
  if(!id){stats.missingId++;continue}
  const lat=Number(String(p.Latitude??"").replace(",",".")),lon=Number(String(p.Longtitude??"").replace(",","."));
  if(!Number.isFinite(lat)||!Number.isFinite(lon)||patrasDistance(lat,lon)>8){stats.invalidLocation++;continue}
  const brand=fuelDaddyText(p.CompanyBrand).slice(0,120),name=fuelDaddyText(p.CompanyName).slice(0,180)||brand||"Ανεξάρτητο πρατήριο";
  const label=brand||"Χωρίς σήμα",group=brands.get(label)||{returned:0,priced:0};
  group.returned++;brands.set(label,group);
  const grade=fuelDaddyGrade(p.FuelType),gradeLabel=fuelDaddyText(p.FuelType).slice(0,60)||"(empty)";
  grades.set(gradeLabel,(grades.get(gradeLabel)||0)+1);
  const currency=fuelDaddyText(p.CurrencySymbol).toUpperCase();
  const amount=fuelDaddyAmount(p.FuelPrice);
  const priceCurrencyOK=currency==="€"||currency==="EUR"||(!currency&&/€|EUR|&euro;|&#8364;/i.test(String(p.FuelPrice??"")));
  let valid=true;
  if(amount===null){stats.missingPrice++;valid=false}
  else if(!priceCurrencyOK){stats.invalidCurrency++;valid=false}
  else if(grade&&grade!==fuel){stats.wrongGrade++;valid=false}
  else if(!grade&&fuel!=="95"){stats.unknownGrade++;valid=false}
  const sourceTime=fuelDaddyText(p.TimeUpdatedString).replace(/\s+/g," ").slice(0,100);
  const old=/\b(?:[2-9]|\d{2,})\s*(?:days?|weeks?|months?|years?)\b|\b(?:weeks?|months?|years?)\s+ago\b/i.test(sourceTime);
  const price=valid?{amount,updatedAt:null,observedAt:capturedAt,sourceTime,source:"FuelDaddy",sourceUrl:"https://www.fueldaddy.gr/patra-patreon-achaias-greece",historical:old}:null;
  const rating=fuelDaddyRating(p),stationUrl=fuelDaddyStationLink(p);
  const key="fueldaddy-"+id,previous=byId.get(key);
  if(previous){
   stats.duplicates++;
   if(!previous.rating&&rating)previous.rating=rating;
   if(!previous.stationUrl&&stationUrl)previous.stationUrl=stationUrl;
   const prior=previous.prices[fuel];
   // A bad duplicate must not suppress a valid price; conflicting valid
   // prices for one ID/grade are not silently resolved by guessing.
   if(prior&&price&&prior.amount!==price.amount){stats.conflictingPrices++;conflicts.add(key);previous.prices={};}
   else if(!prior&&price&&!conflicts.has(key))previous.prices={[fuel]:price};
   continue
  }
  byId.set(key,{id:key,name,brand:brand||"Ανεξάρτητο",lat,lon,rating,stationUrl,prices:price?{[fuel]:price}:{}});
 }
 const stations=[...byId.values()];
 for(const st of stations){if(st.prices[fuel]){const group=brands.get(st.brand)||brands.get("Χωρίς σήμα");if(group)group.priced++}}
 const accepted=stations.filter(st=>st.prices[fuel]).length;
 return {ok:accepted>0,status:accepted?"station-data":rows.length?"no-validated-stations":"no-stations-returned",returned:rows.length,validated:stations.length,accepted,unpriced:stations.length-accepted,rated:stations.filter(st=>st.rating).length,clustered:false,hasTimestamp:stations.some(st=>Boolean(st.prices[fuel]?.sourceTime)),hasAddress:rows.some(p=>Boolean(p?.Address||p?.Street||p?.CompanyAddress||p?.FullAddress)),fields:rows.length?Object.keys(rows.find(p=>p&&typeof p==="object")||{}).filter(k=>/^(GasStationGid|CompanyName|CompanyBrand|FuelPrice|FuelType|Latitude|Longtitude|TimeUpdatedString|Address|Street|CompanyAddress|FullAddress|InternalUrl|CurrencySymbol|AverageRating|TotalRatings)$/.test(k)):[],diagnostics:{...stats,grades:Object.fromEntries(grades),brands:Object.fromEntries(brands)},snapshot:accepted?{mode:"api",source:"FuelDaddy",sourceUrl:"https://www.fueldaddy.gr/patra-patreon-achaias-greece",city:"Πάτρα",capturedAt,declarationDatesVerified:false,partial:true,stations}:null};
}
async function fuelDaddyResult(request,ctx,fuel="95"){
 if(!Object.hasOwn(fuelDaddyCodes,fuel))return {ok:false,status:"unsupported-fuel",fuel};
 const origin=new URL(request.url).origin,cache=caches.default;
 const key=new Request(origin+"/api/_fueldaddy_v9?fuel="+fuel),lastGood=new Request(origin+"/api/_fueldaddy_last_good_v9?fuel="+fuel);
 try{const hit=await cache.match(key);if(hit)return {...await hit.json(),cached:true}}catch{}
 if(fuelDaddyProbePending.has(fuel))return fuelDaddyProbePending.get(fuel);
 const task=(async()=>{
  let result={ok:false,status:"network-error"};
  const lat=38.2464645657136,lon=21.7310992090687;
  const body={SelectedAreaName:"",userPositionLat:lat,userPositionLng:lon,geocodeareaname:"",geocodenortheastLat:0,geocodenortheastLng:0,geocodesouthwestLat:0,geocodesouthwestLng:0,FuelType:fuelDaddyCodes[fuel],SortingType:"price",Companies:["Όλα"],CompanyFilter:"",TextFilter:"",CardPayment:false,OpenNow:false,SelfRefueling:false,IsFirstLoad:true,nelat:38.30,nelng:21.80,swlat:38.19,swlng:21.67,clat:lat,clng:lon,currentmapZoom:13,SkipResults:0,IsBreadCrumbNavigation:"True",SelectedCountry:"GR",SelectedAreaNameEn:"",SelectedMunicipalNameEn:"",SelectedMunicipalPartEn:"",QuerySelectedArea:"False",QueryType:"0",BreadCrumbNavigationUrl:"patra-patreon-achaias-greece",CenterPositionLat:lat,CenterPositionLng:lon,IsNearbyRedirectRadius:"0",NearbyRedirectRadius:0,IsCalculateDistance:false,BreadcrumItem:{url:"patra-patreon-achaias-greece",areaToSearch:"MunicipalPartBreadCrumb"},WatchPositionlat:0,WatchPositionlng:0,AutoGasFilter:"",AutoGas:"",CompressedGasFilter:"",CompressedGas:"",LiquefiedNaturalGasFilter:"",LiquefiedNaturalGas:"",IsFuelBrand:false,FuelTypeName:fuelDaddyCodes[fuel]};
  try{
   const r=await fetch("https://www.fueldaddy.gr/en/map/mapdata",{method:"POST",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify(body),redirect:"manual",signal:AbortSignal.timeout(6000)});
   if(r.status>=300&&r.status<400){
    // Diagnostic only: do not follow redirects or pass cookies, credentials,
    // query strings, tokens, or request bodies to another location.
    let redirectOrigin=null,redirectPath=null,redirectKind="missing-location";
    const location=r.headers.get("location");
    if(location){try{
      const target=new URL(location,"https://www.fueldaddy.gr/en/map/mapdata");
      redirectOrigin=target.origin;
      // Report only a recognized route class; avoid disclosing path tokens.
      const path=target.pathname;
      const isProvider=target.protocol==="https:"&&["fueldaddy.gr","www.fueldaddy.gr"].includes(target.hostname)&&!target.port;
      if(/login|logon|sign.?in|account|auth/i.test(path)){redirectKind="authentication";redirectPath="/login-or-account";}
      else if(/limit|blocked|captcha|challenge|denied/i.test(path)){redirectKind="access-restriction";redirectPath="/restricted";}
      else if(isProvider&&/^\/(?:el\/|en\/)?map\/mapdata\/?$/i.test(path)){redirectKind="canonical-endpoint";redirectPath=path;}
      else if(isProvider&&(path==="/"||path==="/el"||path==="/el/")){redirectKind="home-page";redirectPath=path;}
      else if(isProvider){redirectKind="other-provider-page";}
      else{redirectKind="external-origin";}
    }catch{redirectKind="invalid-location";}}
    result={ok:false,status:"redirect",httpStatus:r.status,redirectOrigin,redirectPath,redirectKind};
   }
   else if(!r.ok)result={ok:false,status:[401,403,429].includes(r.status)?"provider-restricted":"http-error",httpStatus:r.status};
   else if(!(r.headers.get("content-type")||"").includes("json"))result={ok:false,status:"not-json",httpStatus:r.status};
   else if(Number(r.headers.get("content-length"))>1500000)result={ok:false,status:"unexpected-size"};
   else{const raw=await r.text();result=raw.length<=1500000?fuelDaddyProbeResult(JSON.parse(raw),fuel):{ok:false,status:"unexpected-size"}}
  }catch{}
  result={...result,source:"FuelDaddy",city:"Πάτρα",fuel,endpoint:"/en/map/mapdata",testedAt:new Date().toISOString(),diagnosticOnly:true};
  // Retain the last valid response on transient failures only; never bypass access controls.
  if(result.ok&&result.snapshot){
   try{await cache.put(lastGood,json(result,200,"public, max-age=172800"))}catch{}
  }else if(result.status==="network-error"||result.status==="http-error"&&result.httpStatus>=500){
   try{const hit=await cache.match(lastGood);if(hit){const previous=await hit.json();if(previous.snapshot&&Date.now()-Date.parse(previous.snapshot.capturedAt)<=172800000)result={...previous,status:"last-good",upstreamError:result.status,snapshot:{...previous.snapshot,stale:true},testedAt:new Date().toISOString()}}}catch{}
  }
  try{await cache.put(key,json(result,200,"public, max-age="+fuelDaddyProbeTTL))}catch{}
  return result
 })().finally(()=>fuelDaddyProbePending.delete(fuel));
 fuelDaddyProbePending.set(fuel,task);return task
}
async function fuelDaddyProbe(request,ctx){
 const selected=new URL(request.url).searchParams.get("fuel")||"95";
 const {snapshot,...diagnostic}=await fuelDaddyResult(request,ctx,selected);
 return json({...diagnostic,requestedFuelCode:fuelDaddyCodes[selected]||null})
}
async function fuelDaddySupplement(request,env,ctx){
 if(env.FUELDADDY_ENABLED==="0")return null;
 const result=await fuelDaddyResult(request,ctx);
 const d=result.snapshot;
 return d?.stations?.length&&!result.clustered?{...d,stale:Date.now()-Date.parse(d.capturedAt)>86400000}:null;
}

async function handle(request,env,ctx){
 const url=new URL(request.url);
 if(url.pathname==="/api/fueldaddy-test"){
  if(request.method!=="GET")return json({error:"Μη επιτρεπτή μέθοδος"},405);
  return fuelDaddyProbe(request,ctx);
 }
 if(url.pathname==="/api/stations"){
  if(request.method!=="GET")return json({error:"Μη επιτρεπτή μέθοδος"},405);
  const live=await fourrealSnapshot(request,env,ctx);
  return json({stations:(live?.stations||[]).map(({prices,...s})=>s),capturedAt:live?.capturedAt||null},200,"public, max-age=300");
 }
 if(url.pathname==="/api/fuels"){
  if(request.method!=="GET")return json({error:"Μη επιτρεπτή μέθοδος"},405);
  return fuelCatalog(request,env,ctx)
 }
 if(url.pathname!=="/api/prices")return env.ASSETS.fetch(request);
 if(request.method!=="GET")return json({error:"Μη επιτρεπτή μέθοδος"},405);
 const fuel=url.searchParams.get("fuel")||"95";
 if(!["95","98","100","98_100","diesel","superdiesel","premiumdiesel","lpg"].includes(fuel))return json({error:"Άγνωστο καύσιμο"},400);
 const [pilot,snapshot]=await Promise.all([pumperlySnapshot(request,env,ctx,fuel),fourrealFuels.includes(fuel)?fourrealSnapshot(request,env,ctx):Promise.resolve(null)]);
 if(pilot&&!pilot.stale){
  // Separate snapshots preserve provenance and prevent conflicting station IDs.
  const supplementary=snapshot?{...snapshot,stale:Date.now()-Date.parse(snapshot.capturedAt)>86400000,stations:snapshot.stations.filter(st=>st.prices?.[fuel]).map(st=>({...st,prices:{[fuel]:{...st.prices[fuel],source:"4real.gr",sourceUrl:"https://4real.gr"}}}))}:null;
  return json({...pilot,supplementary:supplementary?.stations.length?supplementary:null},200,"public, max-age=300");
 }
 if(fourrealFuels.includes(fuel)){
  if(snapshot){
   const stations=snapshot.stations.map(st=>({...st,prices:st.prices?.[fuel]?{[fuel]:st.prices[fuel]}:{}}));
   if(stations.some(st=>st.prices[fuel]))return json({...snapshot,stations,stale:Date.now()-Date.parse(snapshot.capturedAt)>24*60*60*1000},200,"public, max-age=300");
  }
 }
 // Prefer the last validated provider-authorized snapshot. Do not fetch an
 // undocumented FuelMap endpoint or use a different grade as a substitute.
 try{
  const staticResponse=await env.ASSETS.fetch(new Request(url.origin+"/patra-live.json"));
  if(staticResponse.ok){
   const snapshot=await staticResponse.json();
   if(snapshot.mode==="api"&&Array.isArray(snapshot.stations)&&snapshot.source==="FuelMap (εγκεκριμένη ροή)"&&Number.isFinite(Date.parse(snapshot.capturedAt))){
    const age=Date.now()-Date.parse(snapshot.capturedAt);
    const stations=snapshot.stations.filter(st=>st.prices?.[fuel]).map(st=>({...st,prices:{[fuel]:st.prices[fuel]}}));
    if(stations.length)return json({...snapshot,stations,stale:age>24*60*60*1000},200,"public, max-age=300");
   }
  }
 }catch{}
 if(pilot)return json(pilot,200,"public, max-age=300");
 if(!Object.hasOwn(fuels,fuel))return json({error:"Δεν υπάρχει εγκεκριμένη ροή για αυτό το καύσιμο."},503);
 if(!env.PETROMAP_API_KEY)return json({error:"Δεν έχει ενεργοποιηθεί η αυτόματη ενημέρωση."},503);
 const cacheKey=new Request(url.origin+"/api/prices?fuel="+fuel);
 const cache=caches.default,cached=await cache.match(cacheKey);if(cached)return cached;
 try{
  const params=new URLSearchParams({...fuels[fuel],filter:"circle:21.7346,38.2466,8000",country:"GR",sort:"price",unpriced:"exclude",currency:"EUR"});
  const stations=new Map();let cursor=null,more=false;
  for(let page=0;page<5;page++){
   if(cursor)params.set("cursor",cursor);
   const res=await fetch("https://api.petromap.eu/v2/places?"+params,{headers:{"x-api-key":env.PETROMAP_API_KEY,"Accept":"application/json"},signal:AbortSignal.timeout(10000)});
   if(!res.ok)throw Error("Provider error");
   const data=await res.json();if(!Array.isArray(data.places))throw Error("Invalid response");
   for(const p of data.places){const price=p.fuel?.price,amount=price?.amount;if(p.kind!=="fuel"||price?.currency!=="EUR"||typeof amount!=="number"||amount<=0||amount>5)continue;
     stations.set(p.id,{id:p.id,name:p.network?.name||p.name||"Πρατήριο",street:p.street||p.name||"",city:p.city||"",lat:p.location?.lat,lon:p.location?.lon,prices:{[fuel]:{amount,updatedAt:price.updatedAt||null}}});
   }
   cursor=data.nextCursor;more=Boolean(cursor);if(!cursor)break;
  }
  const response=json({mode:"api",source:"Petromap",sourceUrl:"https://petromap.eu",city:"Πάτρα και γύρω περιοχή (8 km)",capturedAt:new Date().toISOString(),partial:more,stations:[...stations.values()]},200,"public, max-age=43200");
  ctx.waitUntil(cache.put(cacheKey,response.clone()).catch(()=>{}));return response;
 }catch{return json({error:"Η πηγή τιμών δεν απάντησε."},502)}
}
// Exclusive Patras pilot. Setting FUELDADDY_ENABLED=0 restores the previous provider flow.
async function cachedStationCatalog(request,env){
 const origin=new URL(request.url).origin,now=Date.now(),snapshots=[];
 if(env.FUELDADDY_ENABLED!=="0"){
  const grades=["95","98","100","lpg"];
  const results=await Promise.all(grades.map(async fuel=>{
   try{
    const hit=await caches.default.match(new Request(origin+"/api/_fueldaddy_v9?fuel="+fuel));
    const d=hit?await hit.json():null;
    if(d?.snapshot?.stations?.length&&d.snapshot.source==="FuelDaddy"&&Number.isFinite(Date.parse(d.snapshot.capturedAt)))return {...d.snapshot,stale:Boolean(d.snapshot.stale)||now-Date.parse(d.snapshot.capturedAt)>86400000};
   }catch{}
   return null;
  }));snapshots.push(...results.filter(Boolean));
  try{
   const r=await env.ASSETS.fetch(new Request(origin+"/official-diesel-20261203.json"));
   if(r.ok){const d=await r.json();if(d.manualOfficial===true&&Array.isArray(d.stations))snapshots.push({...d,stale:now-Date.parse(d.manualDate+"T23:59:59+02:00")>86400000})}
  }catch{}
 }
 return json({snapshots,cachedOnly:true},200,"no-store");
}
async function fetchFuelDaddyOnly(request,env,ctx){
 const url=new URL(request.url);
 if(url.pathname==='/api/cached-catalog'){if(request.method!=='GET')return json({error:'Μη επιτρεπτή μέθοδος'},405);return cachedStationCatalog(request,env)}
 // Browser-visible Maps Embed API key: restrict to this application's HTTPS host and Maps Embed API only.
 // Do not put a server API credential here. The feature remains usable as an external link without a key.
 if(url.pathname==='/api/streetview-config'){
  if(request.method!=='GET')return json({error:'Μη επιτρεπτή μέθοδος'},405);
  const key=String(env.GOOGLE_MAPS_EMBED_KEY||'').trim();
  return json({embedKey:/^[A-Za-z0-9_-]{20,128}$/.test(key)?key:null});
 }
 if(env.FUELDADDY_ENABLED==="0")return handle(request,env,ctx);
 if(!["/api/prices","/api/stations","/api/fuels"].includes(url.pathname))return handle(request,env,ctx);
 if(request.method!=="GET")return json({error:"Μη επιτρεπτή μέθοδος"},405);
 if(url.pathname==="/api/fuels")return json({source:"FuelDaddy",exclusive:true,fuels:Object.keys(fuelDaddyCodes),confirmedFuels:["95","100","diesel","premiumdiesel","lpg"],partial:true},200,"public, max-age=300");
 if(url.pathname==="/api/stations")return json({source:"FuelDaddy",exclusive:true,stations:[]},200,"public, max-age=300");
 const fuel=url.searchParams.get("fuel")||"95";
 if(!Object.hasOwn(fuelDaddyCodes,fuel))return json({error:"Μη υποστηριζόμενο καύσιμο FuelDaddy",source:"FuelDaddy",exclusive:true},400);
 if(fuel==="diesel"||fuel==="premiumdiesel"){
  try{
   const r=await env.ASSETS.fetch(new Request(url.origin+"/official-diesel-20261203.json"));
   if(r.ok){const d=await r.json();if(d.manualOfficial===true&&Array.isArray(d.stations)&&d.stations.some(s=>Number.isFinite(s.prices?.[fuel]?.amount)))return json({...d,exclusive:true,stale:Date.now()-Date.parse(d.manualDate+"T23:59:59+02:00")>86400000},200,"public, max-age=300")}
  }catch{}
  return json({error:"Δεν είναι διαθέσιμη η προσωρινή εισαγωγή Diesel.",source:"Παρατηρητήριο Τιμών Υγρών Καυσίμων",exclusive:true},503);
 }
 const d=await fuelDaddyResult(request,ctx,fuel);
 if(!d.snapshot?.stations?.length)return json({error:"Δεν επιβεβαιώθηκαν τιμές για αυτό το καύσιμο.",source:"FuelDaddy",exclusive:true,status:d.status},503);
 return json({...d.snapshot,exclusive:true,stale:Boolean(d.snapshot.stale)||Date.now()-Date.parse(d.snapshot.capturedAt)>86400000},200,"public, max-age=300");
}
export default {fetch:fetchFuelDaddyOnly};