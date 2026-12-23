'use strict';
// Bridge to the running Steam client: full owned library, details, install,
// uninstall, download queue. Talks to Steam's SharedJSContext over CEF remote
// debugging, bound to 127.0.0.1 on config.steam.debugPort.
//
// Traps:
// - Steam must be STARTED with STEAM_FLAGS; the flags are ignored when a client is
//   already running. status() reports 'no-port' for that case.
// - A suspended game freezes Steam too (quick resume). Every call then fails fast
//   with 'frozen' instead of hanging, and nothing here ever wakes Steam.
// - SteamClient.* is Steam's private API. It can change in any Steam update, so all
//   use of it lives in this file.
const http = require('http');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const procs = require('./procs');
const { XENV, sleep, run } = require('./util');
const { log } = require('./logger');

const INSTALL = { NONE: 0, CDKEY: 4, CONFIG: 7, EULA: 8, CREATE: 9, SIGNUP: 13, COMPLETE: 14, FAILED: 15, CANCELED: 16 };
const NEEDS_USER = new Set([INSTALL.CDKEY, INSTALL.EULA, INSTALL.SIGNUP]);

const GB = 1e9;
const gb = (n) => `${(Number(n) / GB).toFixed(1)} GB`;

function getJson(url, timeout = 2000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

// Appids reach page code only through here.
function id(appid) {
  const n = Number(appid);
  if (!Number.isInteger(n) || n <= 0) throw new Error('bad appid');
  return n;
}

class Steam {
  constructor({ config }) {
    this.config = config;
    this.ws = null;
    this.connecting = null;
    this.seq = 0;
    this.pending = new Map();
    this.starting = null;
    this.installBusy = false;
  }

  get port() { return Number(this.config.get().steam?.debugPort) || 9223; }

  // -cef-disable-gpu: without it Steam's window is black on this kind of host.
  flags() {
    return ['-cef-disable-gpu', '-cef-enable-debugging', '-devtools-port', String(this.port)];
  }

  // ---- connection ----
  async connect() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return this.ws;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      const tabs = await getJson(`http://127.0.0.1:${this.port}/json`);
      const tab = tabs.find((t) => t.title === 'SharedJSContext');
      if (!tab) throw new Error('Steam is still starting');
      const ws = new WebSocket(tab.webSocketDebuggerUrl, { perMessageDeflate: false, handshakeTimeout: 3000 });
      await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
      ws.on('message', (data) => {
        const m = JSON.parse(data);
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        clearTimeout(p.timer);
        const ex = m.result?.exceptionDetails;
        if (m.error || ex) p.reject(new Error(m.error?.message || ex.exception?.description?.split('\n')[0] || ex.text));
        else p.resolve(m.result.result.value);
      });
      ws.on('error', () => {});
      ws.on('close', () => {
        if (this.ws === ws) this.ws = null;
        for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Steam connection closed')); }
        this.pending.clear();
      });
      this.ws = ws;
      return ws;
    })().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  async eval(expression, timeout = 10000) {
    if (procs.readSteamPidFile() !== null) throw Object.assign(new Error('Steam is frozen with your suspended game'), { code: 'frozen' });
    const ws = await this.connect();
    const n = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(n);
        reject(new Error('Steam did not answer'));
        ws.terminate();
      }, timeout);
      this.pending.set(n, { resolve, reject, timer });
      ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    });
  }

  // off | frozen | starting | no-port | signed-out | ready
  async status() {
    if (procs.readSteamPidFile() !== null) return 'frozen';
    if (!(await procs.steamRunning())) return this.starting ? 'starting' : 'off';
    try {
      const ok = await this.eval("typeof App!=='undefined' && !!App.m_CurrentUser?.strSteamID && typeof appStore!=='undefined' && appStore.allApps.length>0", 4000);
      return ok ? 'ready' : this.starting ? 'starting' : 'signed-out';
    } catch { return this.starting ? 'starting' : 'no-port'; }
  }

  // Start Steam in the background if it is off. Never touches a running client.
  async ensure() {
    const st = await this.status();
    if (st !== 'off') return st;
    if (!this.starting) {
      this.starting = (async () => {
        log('steam', `starting Steam (debug port ${this.port})`);
        spawn('setsid', ['steam', '-silent', ...this.flags()], { env: XENV, detached: true, stdio: 'ignore' }).unref();
        for (let i = 0; i < 60; i++) {
          await sleep(1500);
          if ((await this.status()) === 'ready') { log('steam', 'ready'); return; }
        }
        log('steam', 'did not become ready within 90s');
      })().finally(() => { this.starting = null; });
    }
    return 'starting';
  }

  async waitReady() {
    let st = await this.ensure();
    if (st === 'starting' && this.starting) { await this.starting; st = await this.status(); }
    if (st !== 'ready') throw new Error(STATUS_TEXT[st] || `Steam: ${st}`);
  }

  // Clean restart so the debug port is on. Callers must check that no game is open.
  async restart() {
    log('steam', 'restart requested');
    await run('steam', ['-shutdown'], { timeout: 15000 });
    for (let i = 0; i < 60 && (await procs.steamRunning()); i++) await sleep(1000);
    if (await procs.steamRunning()) return { ok: false, error: 'Steam did not close' };
    await sleep(1500);
    await this.ensure();
    await this.starting;
    const st = await this.status();
    return { ok: st === 'ready', status: st, error: st === 'ready' ? undefined : STATUS_TEXT[st] };
  }

  // ---- library ----
  async games() {
    return JSON.parse(await this.eval(`JSON.stringify(appStore.allApps.filter(a=>a.app_type===1&&a.visible_in_game_list!==false).map(a=>{
      const c=(a.per_client_data||[]).find(x=>x.clientid==='0')||{};
      return {appid:String(a.appid),name:a.display_name,sortAs:a.sort_as||a.display_name.toLowerCase(),installed:!!a.installed,
        status:c.display_status||0,percent:c.status_percentage||0,minutes:a.minutes_playtime_forever||0,
        minutes2w:a.minutes_playtime_last_two_weeks||0,lastPlayed:a.rt_last_time_played||0,size:Number(a.size_on_disk||0),
        capsule:a.library_capsule_filename||'library_600x900.jpg',metacritic:a.metacritic_score||0,
        review:a.review_percentage_without_bombs||0,released:a.rt_original_release_date||a.rt_steam_release_date||0,
        purchased:a.rt_purchased_time||0};}))`));
  }

  async details(appid) {
    // Two callbacks arrive: basic fields first, achievements a moment later.
    const s = await this.eval(`new Promise(r=>{let last=null,h;
      const done=()=>{try{h.unregister()}catch(e){} const d=last; if(!d) return r('null');
        const A=d.achievements||{}; const pick=a=>({name:a.strName,desc:a.bHidden&&!a.bAchieved?'':a.strDescription,at:a.rtUnlocked,pct:a.flAchieved});
        r(JSON.stringify({developer:d.strDeveloperName||'',size:Number(d.lDiskUsageBytes||0),folder:d.strInstallFolder||'',
          updated:d.rtLastUpdated||0,cloud:!!d.bCloudAvailable&&!!d.bCloudEnabledForApp&&!!d.bCloudEnabledForAccount,
          proton:d.strCompatToolDisplayName||'',hero:d.libraryAssets&&d.libraryAssets.strHeroURL||'',
          achievements:A.nTotal?{total:A.nTotal,done:A.nAchieved,recent:(A.vecHighlight||[]).filter(x=>x.bAchieved).slice(0,4).map(pick)}:null}))};
      h=SteamClient.Apps.RegisterForAppDetails(${id(appid)},d=>{last=d; if(d.achievements&&d.achievements.nTotal) setTimeout(done,0)});
      setTimeout(done,2500)})`);
    return JSON.parse(s);
  }

  async folders() {
    const list = JSON.parse(await this.eval(`SteamClient.InstallFolder.GetInstallFolders().then(f=>JSON.stringify(f.map(x=>({
      index:x.nFolderIndex,path:x.strFolderPath,label:x.strUserLabel||x.strDriveName||x.strFolderPath,free:x.nFreeSpace,total:x.nCapacity,
      steamDefault:x.bIsDefaultFolder,mounted:x.bIsMounted}))))`)).filter((f) => f.mounted);
    const want = this.config.get().steam?.installFolder;
    const def = list.find((f) => f.path === want) || list.find((f) => f.steamDefault) || list[0];
    return list.map((f) => ({ ...f, isDefault: f === def }));
  }

  // True while Steam waits for the user to answer a dialog before it starts this game
  // (first-launch notices, cloud conflicts, launch options…).
  async launchNeedsUser(appid) {
    return !!(await this.eval(`SteamClient.Apps.GetActiveGameActions().then(x=>x.some(a=>a.gameid==='${id(appid)}'&&a.bWaitingForUI))`, 3000));
  }

  // ---- install / uninstall ----
  async install(appid, folderPath) {
    const n = id(appid);
    if (this.installBusy) return { ok: false, error: 'another install is being set up' };
    this.installBusy = true;
    try {
      await this.waitReady();
      const folders = await this.folders();
      const f = folderPath ? folders.find((x) => x.path === folderPath) : folders.find((x) => x.isDefault);
      if (!f) return { ok: false, error: 'that drive is not available' };
      // One page-side flow: open → set drive → check space → continue. Steam's own
      // dialog has no time to matter. Licence/CD-key prompts are NEVER accepted here.
      const r = JSON.parse(await this.eval(`new Promise(async r=>{
        let sent=false,over=false,h; const st=[];
        const end=o=>{if(over)return;over=true;try{h.unregister()}catch(e){} r(JSON.stringify({...o,states:st}))};
        const needsUser=${JSON.stringify([...NEEDS_USER])};
        h=SteamClient.Installs.RegisterForShowInstallWizard(async e=>{
          st.push(e.eInstallState);
          if(needsUser.includes(e.eInstallState)) return end({result:'user'});
          if(e.eInstallState===${INSTALL.FAILED}) return end({result:'failed',detail:e.errorDetail||''});
          if(e.eInstallState===${INSTALL.CANCELED}) return end({result:'canceled'});
          if(e.eInstallState===${INSTALL.COMPLETE}) return end({result:'ok'});
          if(e.eInstallState===${INSTALL.CONFIG}&&!sent){ sent=true;
            const c=await SteamClient.Installs.SetInstallFolder(${f.index})||e;
            const need=Number(c.nDiskSpaceRequired||0),free=Number(c.nDiskSpaceAvailable||0);
            if(need&&free&&need>=free){ await SteamClient.Installs.CancelInstall(); return end({result:'space',need,free}); }
            await SteamClient.Installs.ContinueInstall(); setTimeout(()=>end({result:'ok',need}),4000);
          }});
        SteamClient.Installs.OpenInstallWizard([${n}],'0'); setTimeout(()=>end({result:'timeout'}),20000)})`, 30000));
      log('steam', `install ${n} → ${f.path}: ${JSON.stringify(r)}`);
      switch (r.result) {
        case 'ok': return { ok: true, folder: f.path, need: r.need };
        case 'user': return { ok: false, needsUser: true, error: 'Steam needs you to accept a license or enter a key' };
        case 'space': return { ok: false, error: `not enough space: needs ${gb(r.need)}, ${gb(r.free)} free` };
        case 'canceled': return { ok: false, error: 'the install was canceled in Steam' };
        case 'timeout': return { ok: false, error: 'Steam did not start the install' };
        default: return { ok: false, error: `Steam refused the install${r.detail ? `: ${r.detail}` : ''}` };
      }
    } catch (e) {
      log('steam', `install ${n} FAILED:`, e.message);
      return { ok: false, error: e.message };
    } finally { this.installBusy = false; }
  }

  // The launcher has already confirmed with the user: `true` skips Steam's prompt.
  async uninstall(appid) {
    const n = id(appid);
    try {
      await this.waitReady();
      await this.eval(`SteamClient.Installs.OpenUninstallWizard([${n}],'0',true)`);
      for (let i = 0; i < 40; i++) {
        await sleep(500);
        const gone = await this.eval(`(()=>{const a=appStore.GetAppOverviewByAppID(${n});const c=(a?.per_client_data||[]).find(x=>x.clientid==='0');return !a||(!a.installed&&(!c||c.display_status===9))})()`);
        if (gone) { log('steam', `uninstalled ${n}`); return { ok: true }; }
      }
      return { ok: false, error: 'Steam is still removing it, or refused' };
    } catch (e) {
      log('steam', `uninstall ${n} FAILED:`, e.message);
      return { ok: false, error: e.message };
    }
  }

  // ---- downloads ----
  // One subscription per Steam page load; later calls only read the last value.
  async downloads() {
    return JSON.parse(await this.eval(`(async()=>{ if(!window.__mlLauncher){ const s=window.__mlLauncher={};
        SteamClient.Downloads.RegisterForDownloadOverview(d=>{s.o=d}); await new Promise(r=>setTimeout(r,1200)); }
      const o=window.__mlLauncher.o||{}; const p=(o.progress||[])[2]||{};
      return JSON.stringify({appid:o.update_appid?String(o.update_appid):null,paused:!!o.paused,percent:o.overall_percent_complete||0,
        bps:o.update_network_bytes_per_second||0,eta:p.estimated_time_remaining_sec||0,install:!!o.update_is_install,state:o.update_state||''})})()`));
  }

  setDownloadsEnabled(on) { return this.eval(`void SteamClient.Downloads.EnableAllDownloads(${!!on},'0')`); }
}

const STATUS_TEXT = {
  off: 'Steam is not running',
  frozen: 'Steam is frozen with your suspended game. Resume or close it first',
  starting: 'Steam is still starting',
  'no-port': 'Steam was started without library access. Restart it from Settings → Downloads',
  'signed-out': 'Steam is not signed in',
};

module.exports = { Steam, STATUS_TEXT };
