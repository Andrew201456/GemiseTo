const fuels={"95":{fuel:"petrol_95_e5"},"98":{fuel:"petrol_98_e5"},"diesel":{fuelFamily:"diesel"},"lpg":{fuelFamily:"lpg"}};
const json=(data,status=200,cache="no-store")=>Response.json(data,{status,headers:{"Cache-Control":cache,"X-Content-Type-Options":"nosniff"}});
const visibleFuelTypes=["95","98","100","diesel","premiumdiesel","lpg"];
function availableFuelTypes(snapshot){
 const rows=Array.isArray(snapshot?.stations)?snapshot.stations:[];
 return visibleFuelTypes.filter(fuel=>rows.some(s=>{const amount=s.prices?.[fuel]?.amount;return typeof amount==="number"&&Number.isFinite(amount)&&amount>0}));
}
async function fuelCatalog(request,env,ctx){
 const origin=new URL(request.url).origin;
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
   if(available.length)return json({fuels:visibleFuelTypes.filter(k=>available.includes(k))},200,"public, max-age=300");
  }catch{}
 }
 return json({error:"Δεν υπάρχουν διαθέσιμες κατηγορίες."},503);
}
async function handle(request,env,ctx){
 const url=new URL(request.url);
 if(url.pathname==="/api/fuels"){
  if(request.method!=="GET")return json({error:"Μη επιτρεπτή μέθοδος"},405);
  return fuelCatalog(request,env,ctx)
 }
 if(url.pathname!=="/api/prices")return env.ASSETS.fetch(request);
 if(request.method!=="GET")return json({error:"Μη επιτρεπτή μέθοδος"},405);
 const fuel=url.searchParams.get("fuel")||"95";
 if(!["95","98","100","diesel","superdiesel","premiumdiesel","lpg"].includes(fuel))return json({error:"Άγνωστο καύσιμο"},400);
 // Prefer the last validated provider-authorized snapshot. Do not fetch an
 // undocumented FuelMap endpoint or use a different grade as a substitute.
 try{
  const staticResponse=await env.ASSETS.fetch(new Request(url.origin+"/patra-live.json"));
  if(staticResponse.ok){
   const snapshot=await staticResponse.json();
   if(snapshot.mode==="api"&&Array.isArray(snapshot.stations)&&snapshot.source==="FuelMap (εγκεκριμένη ροή)"&&Number.isFinite(Date.parse(snapshot.capturedAt))){
    const age=Date.now()-Date.parse(snapshot.capturedAt);
    const stations=snapshot.stations.filter(st=>st.prices?.[fuel]).map(st=>({...st,prices:{[fuel]:st.prices[fuel]}}));
    return json({...snapshot,stations,stale:age>24*60*60*1000},200,"public, max-age=300");
   }
  }
 }catch{}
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
export default {fetch:handle};