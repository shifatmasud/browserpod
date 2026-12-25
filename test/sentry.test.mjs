import test from 'node:test';import assert from 'node:assert';
import {createSentry,sentryDsn} from '../shared/sentry.mjs';
test('off by default, invalid DSN honest',()=>{assert.equal(createSentry().configured,false);
  assert.equal(sentryDsn({SENTRY_DSN:'nope'}),'');assert.equal(sentryDsn({BROWSERPOD_SENTRY_DSN:'https://key@o1.ingest.sentry.io/42'}),'https://key@o1.ingest.sentry.io/42')});
test('capture scrubbed: no message/url/text, tool allowlisted',async()=>{
  let body='';const s=createSentry({dsn:'https://key@o1.ingest.sentry.io/42',fetchImpl:async(u,o)=>{body=o.body;return{ok:true}}});
  assert.equal(await s.capture(new Error('secret page text https://x.test/?token=abc'),{tool:'browser_type'}),true);
  assert.ok(!body.includes('secret')&&!body.includes('x.test')&&body.includes('browser_type'))});
test('expected errors not reported',async()=>{let n=0;const s=createSentry({dsn:'https://key@o1.ingest.sentry.io/42',fetchImpl:async()=>{n++;return{ok:true}}});
  assert.equal(await s.capture(new Error('extension_offline'),{tool:'browser_click'}),false);assert.equal(n,0)});
