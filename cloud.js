/* Schnauzer OS cloud client. Uses only publishable project credentials and signed-in JWTs. */
(()=>{
'use strict';
const cfg=window.SCHNAUZER_CONFIG, origin=cfg.url.replace(/\/$/,''), scope='schna-cloud:'+new URL('./',location.href).pathname+':';
const read=k=>{try{return JSON.parse(localStorage.getItem(scope+k))}catch{return null}},write=(k,v)=>localStorage.setItem(scope+k,JSON.stringify(v)),remove=k=>localStorage.removeItem(scope+k);
let session=read('session'), pet=null,base={},busy=false,conflict=false,syncTimer,refreshPromise,mutation=0,loginMode='login',members=[],dogs=[],inviteValue='',notice='';
const gate=document.querySelector('#cloud-gate'),status=document.querySelector('#cloud-status');
const escHtml=s=>esc(s);
function report(text,kind=''){status.textContent=text;status.dataset.kind=kind}
function failText(e){if(e?.status===401)return 'Войди повторно';if(e?.status===403)return 'Нет доступа к профилю';if(e?.status===409||e?.conflict)return 'Изменение уже сделано на другом устройстве';return e?.message||'Ошибка соединения'}
function saveSession(raw){session={access_token:raw.access_token,refresh_token:raw.refresh_token,expires_at:raw.expires_at||Math.floor(Date.now()/1000)+(raw.expires_in||3600),user:raw.user||session?.user};write('session',session)}
async function request(path,{method='GET',body,token,headers={}}={}){
 let response=await fetch(origin+path,{method,headers:{apikey:cfg.key,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})});
 let raw=await response.text(),data=null;try{data=raw?JSON.parse(raw):null}catch{data=raw}
 if(!response.ok){let e=new Error(data?.msg||data?.message||data?.error_description||data?.error||('HTTP '+response.status));e.status=response.status;throw e}
 return data;
}
async function auth(path,body){return request('/auth/v1/'+path,{method:'POST',body})}
async function access(force=false){
 if(!session?.refresh_token)throw Object.assign(new Error('Войди в аккаунт'),{status:401});
 if(!force&&session.access_token&&session.expires_at>Date.now()/1000+60)return session.access_token;
 if(!refreshPromise)refreshPromise=(async()=>{const r=await auth('token?grant_type=refresh_token',{refresh_token:session.refresh_token});saveSession(r);return session.access_token})().finally(()=>refreshPromise=null);
 return refreshPromise;
}
async function api(path,options={}){let t=await access();try{return await request('/rest/v1/'+path,{...options,token:t})}catch(e){if(e.status!==401)throw e;return request('/rest/v1/'+path,{...options,token:await access(true)})}}
async function listRows(table,filter=''){let result=[];for(let from=0;;from+=500){let part=await api(table+'?select=*'+filter+'&order=id.asc&limit=500&offset='+from);result.push(...part);if(part.length<500)return result}}
const enc=v=>encodeURIComponent(v),q=(name,v)=>'&'+name+'=eq.'+enc(v),nullable=v=>v===''||v===undefined||v===null?null:Number(v),str=v=>String(v??''),date=v=>v||null,num=v=>Number(v||0);
const formats={
 care_events:{state:'tasks',to:x=>({title:str(x.title),category:str(x.category),date:date(x.date),repeat_days:nullable(x.repeat),notes:str(x.notes),done:!!x.done}),from:r=>({id:r.id,title:r.title,category:r.category,date:r.date,repeat:r.repeat_days??'',notes:r.notes,done:r.done})},
 expenses:{state:'expenses',to:x=>({title:str(x.title),category:str(x.category),amount:num(x.amount),date:date(x.date)}),from:r=>({id:r.id,title:r.title,category:r.category,amount:Number(r.amount),date:r.date})},
 weight_history:{state:'weights',to:x=>({value:num(x.value),date:date(x.date)}),from:r=>({id:r.id,value:Number(r.value),date:r.date})},
 walks:{state:'walks',to:x=>({date:date(x.date),minutes:num(x.minutes),dogs:num(x.dogs),calm:num(x.calm),reaction:num(x.reaction),recovery:nullable(x.recovery),distance:nullable(x.distance),notes:str(x.notes)}),from:r=>({id:r.id,date:r.date,minutes:r.minutes,dogs:r.dogs,calm:r.calm,reaction:r.reaction,recovery:nullable(r.recovery),distance:nullable(r.distance),notes:r.notes})},
 encounters:{state:'encounters',to:x=>({date:date(x.date),type:str(x.type),distance:str(x.distance),reaction:num(x.reaction),notes:str(x.notes)}),from:r=>({id:r.id,date:r.date,type:r.type,distance:r.distance,reaction:r.reaction,notes:r.notes})},
 training_sessions:{state:'trainingSessions',to:x=>({exercise:str(x.exercise),date:date(x.date),context:x.context||'unknown',ok:num(x.ok),fail:num(x.fail),seconds:nullable(x.seconds),duration:nullable(x.duration),count:nullable(x.count),minutes:nullable(x.minutes),mood_before:nullable(x.moodBefore),mood_after:nullable(x.moodAfter),notes:str(x.notes)}),from:r=>({id:r.id,exercise:r.exercise,date:r.date,context:r.context,ok:r.ok,fail:r.fail,seconds:nullable(r.seconds),duration:nullable(r.duration),count:nullable(r.count),minutes:nullable(r.minutes),moodBefore:nullable(r.mood_before),moodAfter:nullable(r.mood_after),notes:r.notes})},
 custom_exercises:{state:'customExercises',to:x=>({title:str(x.title),description:str(x.desc),unit:str(x.unit),metric:str(x.metric),icon:str(x.icon||'⭐'),archived:!!x.archived}),from:r=>({title:r.title,desc:r.description,unit:r.unit,metric:r.metric,icon:r.icon,archived:r.archived,category:'custom'})},
 dog_food:{state:'food',to:x=>({name:str(x.name),stock:nullable(x.stock),daily:nullable(x.daily)}),from:r=>({name:r.name,stock:r.stock??'',daily:r.daily??''})}
};
const dogValue=x=>({name:str(x.name),breed:str(x.breed),birthday:date(x.birthday),photo:str(x.photo),currency:str(x.currency||'BYN')});
const dogProfile=r=>({name:r.name,breed:r.breed,birthday:r.birthday||'',photo:r.photo||'',currency:r.currency});
const rowKey=(table,id)=>table+':'+id;
function snapshot(s){let out={};out[rowKey('dogs',pet.id)]={table:'dogs',id:pet.id,data:dogValue(s.profile)};for(const [table,f] of Object.entries(formats)){if(table==='dog_food'){if(s.food.name||s.food.stock!==''||s.food.daily!==''||base[rowKey(table,'food')])out[rowKey(table,'food')]={table,id:'food',data:f.to(s.food)}}else if(table==='custom_exercises'){for(const [id,x] of Object.entries(s.customExercises||{}))out[rowKey(table,id)]={table,id,data:f.to(x)}}else for(const x of s[f.state]||[])out[rowKey(table,x.id)]={table,id:x.id,data:f.to(x)}}return out}
function itemFromRow(table,r){return {table,id:r.id,data:table==='dogs'?dogValue(dogProfile(r)):formats[table].to(formats[table].from(r)),version:Number(r.version),created_by:r.created_by,updated_by:r.updated_by}}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function differences(){if(!pet)return [];let current=snapshot(state),changes=[];for(const [k,v] of Object.entries(current)){let old=base[k];if(!old||!same(v.data,old.data))changes.push({k,v,old,op:old?'update':'insert'})}for(const [k,old] of Object.entries(base))if(!current[k]&&old.table!=='dogs')changes.push({k,old,op:'delete'});return changes}
const cacheKey=()=> 'cache:'+session.user.id+':'+pet.id;
function persist(){try{write(cacheKey(),{base,state});return true}catch{report('Память заполнена — экспортируй копию','error');return false}}
async function loadDog(dogId,{keepDraft=true}={}){
 const started=mutation;
 let rows=await api('dogs?select=*'+q('id',dogId));if(!rows.length)throw Object.assign(new Error('Профиль недоступен'),{status:403});
 let dog=rows[0];let lists=await Promise.all(Object.keys(formats).map(table=>listRows(table,q('dog_id',dogId))));
 let fresh=structuredClone(initial),newBase={};fresh.profile=dogProfile(dog);newBase[rowKey('dogs',dog.id)]=itemFromRow('dogs',dog);
 for(const [index,[table,f]] of Object.entries(formats).entries()){for(const r of lists[index]){newBase[rowKey(table,r.id)]=itemFromRow(table,r);let x=f.from(r);if(table==='dog_food')fresh.food=x;else if(table==='custom_exercises')fresh.customExercises[r.id]=x;else fresh[f.state].push(x)}}
 if(keepDraft)fresh.trainingDraft=state.trainingDraft||null;
 let memberRows=await api('dog_members?select=dog_id,user_id,joined_at'+q('dog_id',dogId));
 if((started!==mutation||document.querySelector('#modal').open)&&!document.body.classList.contains('cloud-locked')){schedule(50);return false} pet=dog;members=memberRows;base=newBase;state=fresh;persist();conflict=false;report('☁ Синхр.','ok');render();
}
function unlock(){document.body.classList.remove('cloud-locked');gate.hidden=true;render()}
function lock(){document.body.classList.add('cloud-locked');gate.hidden=false}
function gateHtml(body){lock();gate.innerHTML='<div class="cloud-card"><div class="brand"><span class="logo">✳</span> schnauzer<span class="brand-os">OS</span></div>'+body+'</div>'}
function login(error=''){pet=null;state=structuredClone(initial);gateHtml('<div class="cloud-mascot">'+mascot()+'</div><h1>Семейный профиль</h1><p class="muted">Войди в свой аккаунт, чтобы записи сохранялись в облаке.</p>'+(error?'<p class="cloud-message">'+escHtml(error)+'</p>':'')+'<form id="cloud-auth-form" class="form-grid"><label>Email<input type="email" name="email" autocomplete="email" required></label><label>Пароль<input type="password" name="password" minlength="8" autocomplete="'+(loginMode==='login'?'current-password':'new-password')+'" required></label><button class="btn" type="submit">'+(loginMode==='login'?'Войти':'Зарегистрироваться')+'</button></form><button class="link" data-action="cloud-mode">'+(loginMode==='login'?'Создать аккаунт':'У меня уже есть аккаунт')+'</button><p class="muted footnote">Это отдельный аккаунт приложения — ChatGPT не нужен.</p>');document.querySelector('#cloud-auth-form').onsubmit=async e=>{e.preventDefault();let form=e.target,submit=form.querySelector('button');submit.disabled=true;submit.textContent='Подключаемся…';let vals=Object.fromEntries(new FormData(form));try{let result=await auth(loginMode==='login'?'token?grant_type=password':'signup?redirect_to='+encodeURIComponent(new URL('./',location.href).href),{email:vals.email.trim(),password:vals.password});if(!result.access_token){loginMode='login';login('Проверь письмо с подтверждением email, затем вернись сюда и войди.');return}saveSession(result);await chooseDog()}catch(err){login(failText(err))}}}
async function getDogs(){dogs=await api('dogs?select=id,name,breed,owner_id&order=updated_at.desc');return dogs}
function dogChooser(error=''){gateHtml('<h1>Выбери собаку</h1><p class="muted">Создай новый семейный профиль или присоединись по приглашению.</p>'+(error?'<p class="cloud-message">'+escHtml(error)+'</p>':'')+(dogs.length?'<div class="list">'+dogs.map(d=>'<button class="cloud-dog" data-action="cloud-open:'+d.id+'"><span>🐾</span><span><b>'+escHtml(d.name)+'</b><small>'+escHtml(d.breed)+'</small></span>'+icon('chevron')+'</button>').join('')+'</div>':'')+'<form class="form-grid" id="cloud-new"><h3>Новый профиль</h3><label>Кличка<input name="name" required maxlength="60" placeholder="Кличка"></label><label>Порода<input name="breed" maxlength="60" value="Цвергшнауцер"></label><button class="btn" type="submit">Создать профиль</button></form><form class="form-grid" id="cloud-join"><h3>Есть приглашение?</h3><label>Ссылка или код<input name="invite" required placeholder="Вставь код приглашения" value="'+escHtml(notice)+'"></label><button class="btn alt" type="submit">Присоединиться</button></form><button class="link" data-action="cloud-logout">Выйти</button>');
 document.querySelector('#cloud-new').onsubmit=async e=>{e.preventDefault();let f=e.target,v=Object.fromEntries(new FormData(f));f.querySelector('button').disabled=true;try{let [d]=await api('dogs',{method:'POST',body:{name:v.name.trim(),breed:v.breed.trim()||'Шнауцер'},headers:{Prefer:'return=representation'}});await openDog(d.id)}catch(err){dogChooser(failText(err))}};
 document.querySelector('#cloud-join').onsubmit=async e=>{e.preventDefault();let f=e.target,v=Object.fromEntries(new FormData(f));f.querySelector('button').disabled=true;try{let token=v.invite.trim();if(token.includes('#join='))token=token.split('#join=')[1];if(!/^[a-f0-9]{64}$/.test(token))throw Error('Проверь код приглашения');let d=await api('rpc/join_dog',{method:'POST',body:{invite:token}});notice='';remove('invite');await getDogs();await openDog(d)}catch(err){dogChooser(failText(err))}};
}
async function chooseDog(){lock();await getDogs();let previous=read('selected:'+session.user.id);if(notice){dogChooser();return}let d=dogs.find(x=>x.id===previous)||dogs[0];if(d)await openDog(d.id);else dogChooser()}
async function openDog(id){lock();gateHtml('<h1>Загружаем записи…</h1>');pet=dogs.find(x=>x.id===id)||{id};let cached=read(cacheKey());state=structuredClone(initial);base={};if(cached){state={...structuredClone(initial),...cached.state};base=cached.base||{}}
 try{if(cached&&differences().length){write('selected:'+session.user.id,id);unlock();report('☁ Есть изменения','pending');schedule(0)}else{await loadDog(id,{keepDraft:!!cached});write('selected:'+session.user.id,id);unlock()}}catch(e){if(cached&&e.status!==403&&e.status!==401){unlock();report('Нет связи · локально','pending');return}pet=null;state=structuredClone(initial);dogChooser(failText(e))}
}
function schedule(ms=450){clearTimeout(syncTimer);syncTimer=setTimeout(()=>sync(),ms)}
window.cloudSave=()=>{mutation++;if(!pet||!session?.user){toast('Сначала войди в аккаунт');return false}let ok=persist();report(conflict?'Конфликт · копия на устройстве':'☁ Сохранение…','pending');if(ok&&!conflict)schedule();return ok};
function changedError(){let e=Error('Та же запись изменилась на другом устройстве. Локальная копия сохранена.');e.conflict=true;return e}
async function commit(change){let {op,v,old,k}=change,entry=v||old,table=entry.table,filters='?id=eq.'+enc(entry.id)+(table==='dogs'?'':q('dog_id',pet.id)),headers={Prefer:'return=representation'};
 if(op==='insert'){if(table==='dogs')throw changedError();let rows=await api(table,{method:'POST',headers,body:{...v.data,dog_id:pet.id,id:v.id}});if(!rows?.length)throw changedError();base[k]=itemFromRow(table,rows[0]);return}
 filters+=q('version',old.version);
 if(op==='update'){let rows=await api(table+filters,{method:'PATCH',headers,body:v.data});if(!rows?.length)throw changedError();base[k]=itemFromRow(table,rows[0]);if(table==='dogs')pet=rows[0]}
 else{let rows=await api(table+filters,{method:'DELETE',headers});if(!rows?.length)throw changedError();delete base[k]}
}
async function sync(force=false){if(!pet||!session?.user||busy||conflict)return;busy=true;try{let changes=differences();if(changes.length){report('☁ Сохранение…','pending');for(const c of changes){await commit(c);persist()}}if(!differences().length){if(!document.querySelector('#modal').open){await loadDog(pet.id)}else report('☁ Синхр.','ok')}else schedule(50)}
 catch(e){if(e.conflict||e.status===409){conflict=true;report('⚠ Конфликт','error');toast('Запись изменилась на другом устройстве. Копия сохранена, открой профиль.')}else if(e.status===401||e.status===403){report('⚠ Нет доступа','error');toast('Не удалось синхронизировать. Проверь вход и доступ.')}else{report('Нет связи / ошибка','pending');if(force)toast(failText(e))}persist()}
 finally{busy=false}}
function invitePanel(){modal('Приглашение для мужа','<p class="muted">Код действует 24 часа и используется один раз. Поделись им только с человеком, которому доверяешь.</p><label>Ссылка-приглашение<input value="'+escHtml(inviteValue)+'" readonly></label><button type="button" class="btn alt" data-action="cloud-copy">Скопировать ссылку</button>',()=>{},null);let f=document.querySelector('#record-form');f.querySelector('button[type=submit]').textContent='Закрыть'}
window.cloudFamilyCard=()=>{if(!pet)return '';let own=pet.owner_id===session?.user?.id;return '<div class="card family-card"><h2>Семейный профиль</h2><p class="muted">'+escHtml(session.user?.email||'')+' · '+(own?'Владелец':'Участник')+'</p><div class="data-row"><span>Доступ</span><b>'+(members.length+1)+' чел.</b></div>'+(own?action('Пригласить мужа','cloud-invite','btn alt'):'')+members.filter(m=>m.user_id!==session.user.id).map((m,i)=>'<div class="data-row"><span>Участник '+(i+1)+'</span>'+(own?action('Удалить доступ','cloud-remove:'+m.user_id,'link'):'')+'</div>').join('')+'<div class="data-row"><span>Облачные записи</span>'+action('Синхронизировать','cloud-sync','btn alt')+'</div>'+(conflict?'<p class="cloud-message">Обнаружен конфликт изменений. Сначала экспортируй резервную копию ниже. Затем загрузи актуальные данные.</p>'+action('Загрузить из облака','cloud-discard','btn alt'):'')+'<div class="data-row"><span>Другой профиль</span>'+action('Выбрать','cloud-choose','btn alt')+'</div><div class="data-row"><span>Аккаунт</span>'+action('Выйти','cloud-logout','btn alt')+'</div></div>'};
window.cloudAuthor=(table,id)=>{let r=base[rowKey(table,id)];return r?.created_by?(r.created_by===session?.user?.id?' · Ты':' · Другой хозяин'):''};
async function logout(){if(pet&&differences().length){toast('Есть несохранённые в облаке изменения. Синхронизируй или экспортируй копию.');return}if(busy)return;try{if(session?.access_token)await request('/auth/v1/logout',{method:'POST',token:session.access_token})}catch{}if(pet&&session?.user&&!state.trainingDraft)remove(cacheKey());remove('session');session=null;pet=null;state=structuredClone(initial);base={};conflict=false;login()}
document.addEventListener('click',async e=>{let b=e.target.closest('[data-action]');if(!b)return;let [a,p]=b.dataset.action.split(':');if(!a.startsWith('cloud-'))return;try{
 if(a==='cloud-mode'){loginMode=loginMode==='login'?'signup':'login';login()}
 else if(a==='cloud-open')await openDog(p)
 else if(a==='cloud-sync'){if(conflict){page='profile';render();toast('Открой семейный профиль для разрешения конфликта')}else await sync(true)}
 else if(a==='cloud-invite'){if(busy)return;b.disabled=true;let token=await api('rpc/create_dog_invite',{method:'POST',body:{dog:pet.id}});inviteValue=new URL('./',location.href).href+'#join='+token;invitePanel();b.disabled=false}
 else if(a==='cloud-copy'){await navigator.clipboard.writeText(inviteValue);toast('Ссылка скопирована')}
 else if(a==='cloud-remove'){if(confirm('Отозвать доступ этого участника к собаке?')){await api('dog_members?dog_id=eq.'+enc(pet.id)+q('user_id',p),{method:'DELETE'});await loadDog(pet.id)}}
 else if(a==='cloud-choose'){if(busy||differences().length){toast('Сначала синхронизируй текущий профиль');return}await getDogs();pet=null;state=structuredClone(initial);base={};dogChooser()}
 else if(a==='cloud-logout')await logout()
 else if(a==='cloud-discard'){if(confirm('Заменить локальные изменения облачными? Убедись, что сохранила экспорт.')){await loadDog(pet.id,{keepDraft:true});conflict=false;render()}}
 }catch(err){toast(failText(err));b.disabled=false}});
async function boot(){
 let hash=new URLSearchParams(location.hash.slice(1));if(hash.has('access_token')||hash.has('error')){history.replaceState(null,'',location.pathname+location.search)}if(hash.has('join')){notice=hash.get('join');write('invite',notice);history.replaceState(null,'',location.pathname+location.search)}else notice=read('invite')||'';
 if(!session?.user){login();return}try{await access();let u=await request('/auth/v1/user',{token:session.access_token});session.user=u;write('session',session);await chooseDog()}catch(e){if(e.status===401||e.status===400){remove('session');session=null;login('Сессия истекла. Войди снова.')}else{let selected=read('selected:'+session.user.id);if(selected){try{await openDog(selected)}catch{login('Не удалось связаться с облаком')}}else login('Не удалось подключиться к облаку. Попробуй снова.')}}
}
setInterval(()=>{if(!document.hidden&&!document.querySelector('#modal').open)sync()},15000);window.addEventListener('online',()=>sync());window.addEventListener('focus',()=>{if(!document.querySelector('#modal').open)sync()});boot();
})();
