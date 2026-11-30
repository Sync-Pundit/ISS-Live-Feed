"""Deterministic browser integration; providers are fixtures, not live-media checks.
Serve public/ on 127.0.0.1:8793, then run this file with Python Playwright installed.
Set ISS_TEST_ORIGIN/ISS_TEST_CHROMIUM to use another local test server/browser.
Screenshots and the report are written to the ignored output/history-ui/ directory.
"""
import asyncio,json,os,pathlib,datetime
from urllib.parse import urlsplit,parse_qs
from playwright.async_api import async_playwright
ROOT=pathlib.Path(__file__).resolve().parents[1]/'output/history-ui';ROOT.mkdir(parents=True,exist_ok=True)
ORIGIN=os.environ.get('ISS_TEST_ORIGIN','http://127.0.0.1:8793')
video={'url':'https://youtu.be/p60kliiJUTs','videoId':'p60kliiJUTs','publisher':'NASA','domain':'youtu.be','coverage':'official','language':'en','languageName':'English','availability':'Replay link · availability unverified','archived':True}
def event(id,title,date,precision='Minute',videos=None):return {'id':'event:'+id,'title':title,'date':date,'precision':precision,'category':'Docking','operator':'NASA','stale':False,'videos':[video] if videos is None else videos,'lastUpdated':'2026-11-29T10:00:00Z'}
upcoming=event('current','Upcoming station arrival','2026-12-02T10:00:00Z')
tentative=event('tentative','Tentative mission','2026-01-01T00:00:00Z','Year')
archive=[{**event(str(i),'Archived mission '+str(i),'2026-11-27T10:00:00Z'),'archiveReason':'dated_grace_elapsed'} for i in range(26)]
archive.append(event('empty','Archived event without video','2026-11-26T10:00:00Z',videos=[]))
facets={'types':['Docking'],'languages':[['en','English']],'broadcasters':['NASA']}
YT="window.__loaded=[];window.YT={PlayerState:{ENDED:0,PLAYING:1},Player:class{constructor(t,o){window.__loaded.push(o.videoId);this.loadVideoById=id=>window.__loaded.push(id);}destroy(){}}};window.__automatic=[];window.addEventListener('iss-events-updated',e=>window.__automatic.push(e.detail.map(x=>x.id)));"
async def main():
 report=[]
 async with async_playwright() as p:
  browser=await p.chromium.launch(executable_path=os.environ.get('ISS_TEST_CHROMIUM','/usr/bin/chromium'),headless=True,env={k:os.environ[k] for k in ['PATH','HOME','LANG','TMPDIR'] if k in os.environ},args=['--disable-dev-shm-usage'])
  try:
   for width,height in [(1280,900),(390,844)]:
    context=await browser.new_context(viewport={'width':width,'height':height},color_scheme='dark');page=await context.new_page();errors=[];calls=[]
    page.on('pageerror',lambda e:errors.append(str(e)));await page.add_init_script(YT)
    async def route(r):
     u=urlsplit(r.request.url);q={k:v[0] for k,v in parse_qs(u.query).items()}
     if not r.request.url.startswith(ORIGIN+'/'):return await r.abort()
     if u.path=='/assets/js/app.js':return await r.fulfill(content_type='application/javascript',body="import {initStream} from './stream.js';import {initEvents} from './events.js';initStream();initEvents();")
     if u.path=='/api/stream':return await r.fulfill(json={'status':'live','videoId':'coverage001','title':'Current station fixture'})
     if u.path=='/api/events':
      calls.append(q)
      if 'changes' in q:return await r.fulfill(json={'changes':[{'observedAt':'2026-11-29T10:00:00Z','event':archive[0]}]})
      view=q.get('view');items=archive if view=='archive' else [tentative] if view=='tentative' else [upcoming]
      if not view:return await r.fulfill(json={'status':'ok','events':[upcoming]})
      items=[e for e in items if (q.get('videosOnly')=='false' or e['videos']) and (not q.get('q') or q['q'].lower() in e['title'].lower())]
      offset=int(q.get('offset','0'));selected=items[offset:offset+24]
      return await r.fulfill(json={'status':'ok','view':view,'events':selected,'nextOffset':offset+24 if len(items)>offset+24 else None,'facets':facets,'checkedAt':'2026-11-30T20:00:00Z','lastSuccessfulAt':'2026-11-30T19:30:00Z','note':'Bounded history coverage; replay availability is unverified.'})
     await r.continue_()
    await page.route('**/*',route);await page.goto(ORIGIN,wait_until='domcontentloaded')
    await page.get_by_role('heading',name='Upcoming station arrival',exact=True).wait_for();initial=await page.evaluate('JSON.stringify(window.__loaded)')
    await page.get_by_role('button',name='Tentative',exact=True).click();await page.get_by_role('heading',name='Tentative mission',exact=True).wait_for()
    assert 'date to be confirmed' in await page.locator('.event-time').inner_text()
    await page.get_by_role('button',name='Archive',exact=True).click();await page.get_by_role('heading',name='Archived mission 0',exact=True).wait_for()
    assert await page.evaluate('JSON.stringify(window.__loaded)')==initial
    assert await page.locator('.event-card').count()==24
    await page.locator('#events-more').click();await page.get_by_role('heading',name='Archived mission 25',exact=True).wait_for()
    assert await page.locator('.event-card').count()==26
    await page.locator('#events-broadcaster').select_option('NASA');await page.wait_for_timeout(100)
    await page.locator('#events-language').select_option('en');await page.locator('#events-from').fill('2026-11-01');await page.locator('#events-to').fill('2026-11-30');await page.wait_for_timeout(150)
    await page.locator('#events-search').fill('Archived mission 0');await page.wait_for_timeout(400)
    assert await page.locator('.event-card').count()==1
    last=[c for c in calls if c.get('view')][-1]
    assert all(last.get(k)==v for k,v in {'broadcaster':'NASA','language':'en','from':'2026-11-01','to':'2026-11-30','q':'Archived mission 0'}.items()),last
    await page.locator('.event-history summary').click();await page.locator('.event-history li').wait_for()
    assert 'source links' in await page.locator('.event-history li').inner_text()
    assert 'Replay link' in await page.locator('.event-card').inner_text()
    await page.get_by_role('button',name='Watch Archived mission 0 with NASA',exact=True).click()
    assert (await page.evaluate('window.__loaded'))[-1]=='p60kliiJUTs'
    await page.locator('#mission-events').screenshot(path=str(ROOT/f'catalog-{width}.png'))
    await page.locator('#events-search').fill('not found');await page.wait_for_timeout(400)
    assert await page.locator('.event-card').count()==0
    assert not await page.evaluate('document.documentElement.scrollWidth>innerWidth')
    assert await page.evaluate('window.__automatic.every(ids=>ids.length===1&&ids[0]==="event:current")')
    assert not errors,errors
    report.append({'width':width,'views':True,'pagination':True,'filters':True,'change_history':True,'explicit_replay':True,'archive_did_not_replace_automatic_candidates':True,'overflow':False,'page_errors':errors})
    await context.close()
  finally:await browser.close()
 (ROOT/'report.json').write_text(json.dumps(report,indent=2));print(json.dumps(report,indent=2))
asyncio.run(main())
