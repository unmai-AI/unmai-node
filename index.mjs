import {promisify} from 'node:util';

const cookieName = '__Host-unmai_chat';
const cookie = {secure:true, httpOnly:true, sameSite:'lax', path:'/'};
const session = (req, method) => promisify(req.session[method]).call(req.session);
const actions = ['login','backup','change','recover','confirm','me','logout'];

// Express 5, after express-session and a size-limited JSON parser.
export function mountAuth(app, {origin, clientId, secret, server='https://unm.ai', chat=false}) {
  for (const url of [origin,server]) {
    if (new URL(url).origin !== url || !url.startsWith('https://')) throw new Error('Exact HTTPS origins required');
  }
  if (!clientId || !secret) throw new Error('Missing Auth credentials');
  const authorization = 'Basic '+Buffer.from(clientId+':'+secret).toString('base64');

  async function call(req, action, fields={}) {
    const result = await fetch(server+'/api/unmai-auth/sdk/'+action, {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(20000),
      headers:{authorization, accept:'application/json','content-type':'application/json'},
      body:JSON.stringify({...fields, ip:req.ip, token:req.session.unmaiToken}),
    });
    if (!result.ok) throw Object.assign(new Error('Auth request failed'), {status:result.status});
    return result.json();
  }

  async function clear(req,res) {
    if (chat) res.clearCookie(cookieName,cookie);
    await session(req,'regenerate');
  }

  app.post('/auth/:action', async (req,res) => {
    res.set('Cache-Control','private, no-store');
    const {action} = req.params;
    if (!actions.includes(action)) return res.sendStatus(404);
    if (!req.secure || req.get('origin') !== origin || !req.is('application/json')) return res.sendStatus(403);
    const fields = {};
    if (action === 'confirm') {
      if (!req.session.unmaiTicket) return res.sendStatus(400);
      fields.ticket = req.session.unmaiTicket;
      fields.otp = req.body?.otp;
    }
    if (['login','change','recover'].includes(action)) fields.phone = req.body?.phone;
    if (action === 'recover') fields.backup = req.body?.backup;
    if (action === 'login') fields.chat = chat;
    let data;
    try {
      data = await call(req,action,fields);
    } catch (error) {
      if (action === 'logout' || (action === 'me' && error.status === 401)) await clear(req,res);
      return res.sendStatus([400,401,403,409,422,429].includes(error.status) ? error.status : 503);
    }
    if (data.ticket) {
      req.session.unmaiTicket = data.ticket;
      await session(req,'save');
      return res.json({step:data.step});
    }
    if (action === 'confirm') delete req.session.unmaiTicket;
    if (data.token) {
      await session(req,'regenerate');
      req.session.unmaiToken = data.token;
      await session(req,'save');
      if (chat && data.chatTicket) res.cookie(cookieName,data.chatTicket,{...cookie,maxAge:3600000});
    }
    if (data.signedOut) await clear(req,res);
    return res.json({subject:data.subject, backup:data.backup, signedOut:data.signedOut});
  });

  return async function requireCustomer(req,res,next) {
    res.set('Cache-Control','private, no-store');
    if (!req.session.unmaiToken) return res.sendStatus(401);
    try {
      const {subject} = await call(req,'me');
      if (!subject) return res.sendStatus(401);
      req.customer = {issuer:server+'/unmai-auth', subject};
    } catch (error) {
      if (error.status === 401) await clear(req,res);
      return res.sendStatus(error.status === 401 ? 401 : 503);
    }
    next();
  };
}

// Server-only verification. Does not require Express or an Auth application.
export function verification(apiKey, server='https://unm.ai') {
  if (!apiKey || !server.startsWith('https://') || new URL(server).origin !== server) {
    throw new Error('Provide a verification API key and exact HTTPS origin.');
  }
  async function request(path, data) {
    const response = await fetch(server+'/api/v1/verifications/otp'+path, {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(45000),
      headers:{Authorization:'Bearer '+apiKey, Accept:'application/json','Content-Type':'application/json'},
      body:JSON.stringify(data)
    });
    const result = await response.json().catch(()=>null);
    if (!response.ok || !result?.data?.id || result.data.single_use !== true) {
      throw Object.assign(new Error('Verification request failed'), {
        status:response.status, code:result?.error?.code
      });
    }
    return result.data;
  }
  async function confirm(id, proof, conversationId) {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid verification ID.');
    const result = await request('/'+id+'/verify', {...proof, conversation_id:conversationId});
    if (result.id !== id || result.status !== 'verified' ||
        (result.conversation_id ?? null) !== (conversationId ?? null)) throw new Error('Verification mismatch.');
    return result;
  }
  return {
    send({channel, to, consent, templateId, conversationId, ttlSeconds, idempotencyKey, magicLink=false}) {
      if (!['sms','email','telegram','whatsapp'].includes(channel) || consent !== true) {
        throw new Error('Select a channel and confirm consent.');
      }
      if (magicLink && channel !== 'email') throw new Error('Magic links require email.');
      return request('', {channel, [channel==='email'?'email':'phone']:to, consent,
        magic_link:magicLink || undefined, template_id:templateId, conversation_id:conversationId,
        ttl_seconds:ttlSeconds, idempotency_key:idempotencyKey});
    },
    verify(id, otp, conversationId) {
      return confirm(id, {otp}, conversationId);
    },
    async verifyMagicLink(id, token, conversationId) {
      if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid magic link.');
      const result = await confirm(id, {magic_token:token}, conversationId);
      if (result.magic_link !== true) throw new Error('Verification mismatch.');
      return result;
    }
  };
}

// Mount after JSON and session middleware, before mountAuth. The caller binds
// each verification to a local account at send time, never from a callback body.
export function mountEmailConfirmation(app, {origin, codes, onVerified}) {
  if (new URL(origin).origin !== origin || !origin.startsWith('https://') ||
      typeof codes?.verifyMagicLink !== 'function' || typeof onVerified !== 'function') {
    throw new Error('Configure the HTTPS origin, verification client and onVerified callback.');
  }
  app.post('/auth/magic-link', async (req,res) => {
    res.set('Cache-Control','private, no-store');
    if (!req.secure || req.get('origin') !== origin || !req.is('application/json')) return res.sendStatus(403);
    const pending = req.session.pendingEmail;
    if (!pending?.id || !pending.accountId) return res.sendStatus(400);
    try {
      await codes.verifyMagicLink(pending.id, req.body?.magic_token, pending.conversationId);
    } catch {
      return res.sendStatus(422);
    }
    await session(req,'regenerate');
    await onVerified(req, pending.accountId);
    await session(req,'save');
    return res.json({verified:true});
  });
}
