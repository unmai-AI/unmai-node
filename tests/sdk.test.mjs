import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mountAuth} from '../index.mjs';

test('Express keeps credentials and challenges server side, validates origin and clears local session on logout failure', async t => {
  const origin='https://shop.example.org';
  let handle, body, response, status=200, cookie;
  const session={save(cb){cb()},regenerate(cb){delete this.unmaiToken;delete this.unmaiTicket;cb()}};
  const req={session, ip:'192.0.2.1',secure:true,is:()=>true,get:()=>origin};
  const res={set(){},json(value){return JSON.parse(JSON.stringify(value))},sendStatus(s){return s},
    cookie(name,value,opts){assert.ok(opts.httpOnly && opts.secure);cookie=value},clearCookie(){cookie=null}};
  const guard=mountAuth({post(path,fn){handle=fn}}, {origin,secret:'test',clientId:'app',chat:true});
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    body=JSON.parse(options.body);
    return Response.json(response,{status});
  });
  const send=(action,fields={})=>handle({...req,params:{action},body:fields},res);
  req.get=()=> 'https://other.example.org';
  assert.equal(await send('login'),403);
  req.get=()=>origin;
  response={step:'login',ticket:'real'};
  assert.deepEqual(await send('login',{phone:'9486563697',token:'spoof'}),{step:'login'});
  assert.equal(body.token,undefined);
  response={subject:'id',token:'secret',chatTicket:'cookie'};
  assert.deepEqual(await send('confirm',{ticket:'spoof',otp:'123456'}),{subject:'id'});
  assert.equal(body.ticket,'real');
  assert.equal(cookie,'cookie');
  await guard(req,res,()=>{});
  assert.equal(req.customer.subject,'id');
  assert.equal(body.token,'secret');
  status=503;
  assert.equal(await send('logout'),503);
  assert.equal(cookie,null);
  assert.equal(session.unmaiToken,undefined);
});

import {verification} from '../index.mjs';

test('one server key for all delivery channels, with conversation and consent checks', async t => {
  const id='11111111-2222-3333-4444-555555555555';
  const client=verification('wsk_test');
  let fields, status=201;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(options.headers.Authorization,'Bearer wsk_test');
    assert.equal(options.redirect,'error');
    fields=JSON.parse(options.body);
    return Response.json({data:{id,single_use:true,status:status===201?'sent':'verified',conversation_id:42}}, {status});
  });
  assert.throws(()=>client.send({channel:'telegram',to:'14155551234'}));
  for (const channel of ['email','sms','telegram','whatsapp']) {
    const to=channel==='email'?'user@example.org':'919486563697';
    await client.send({channel,to,consent:true,conversationId:42,templateId:channel==='whatsapp'?3:undefined});
    assert.equal(fields[channel==='email'?'email':'phone'],to);
    assert.equal(fields.conversation_id,42);
    if (channel==='whatsapp') assert.equal(fields.template_id,3);
  }
  status=200;
  await assert.rejects(client.verify(id,'123456',41));
  assert.equal((await client.verify(id,'123456',42)).status,'verified');
});

import {mountEmailConfirmation} from '../index.mjs';

test('email callback requires the initiating session and uses the server-selected account', async t => {
  const id='11111111-2222-3333-4444-555555555555';
  const token='a'.repeat(64);
  const codes=verification('wsk_test');
  const origin='https://shop.example.org';
  let handle, body, verified;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    body=JSON.parse(options.body);
    return Response.json({data:{id,single_use:true,magic_link:true,status:body.magic_token?'verified':'sent'}});
  });
  await codes.send({channel:'email',to:'user@example.org',consent:true,magicLink:true});
  assert.equal(body.magic_link,true);
  mountEmailConfirmation({post(path,fn){handle=fn}}, {origin,codes,onVerified(req,accountId){verified=accountId}});
  const req={secure:true,get:()=>origin,is:()=>true,body:{magic_token:token,accountId:99},session:{
    regenerate(cb){delete this.pendingEmail;cb()},save(cb){cb()}
  }};
  const res={set(){},sendStatus(s){return s},json(value){return value}};
  assert.equal(await handle(req,res),400);
  req.session.pendingEmail={id,accountId:7};
  assert.equal(await handle({...req,get:()=> 'https://other.example.org'},res),403);
  assert.deepEqual(await handle(req,res),{verified:true});
  assert.deepEqual(body,{magic_token:token});
  assert.equal(verified,7);
  assert.equal(await handle(req,res),400);
});
