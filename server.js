const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 5500);
const rooms = new Map();
const PUBLIC_FILES = new Set(['index.html','app.js','styles.css']);
const MIME = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.svg':'image/svg+xml' };
const ranks = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
const rankNames = {A:'Ace',2:'Two',3:'Three',4:'Four',5:'Five',6:'Six',7:'Seven',8:'Eight',9:'Nine',10:'Ten',J:'Jack',Q:'Queen',K:'King'};
const suits = ['♠','♥','♦','♣'];
const id = () => crypto.randomBytes(8).toString('hex');
const code = () => crypto.randomBytes(3).toString('hex').toUpperCase();

function json(res, status, data) { res.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'no-store'}); res.end(JSON.stringify(data)); }
function publicRoom(room, viewer) {
  const me = room.players.find(p => p.id === viewer);
  return { code:room.code, name:room.name, limit:room.limit, timer:room.timer, host:room.host, phase:room.phase,
    players:room.players.map(p => ({id:p.id,name:p.name,ready:p.ready,cards:p.hand.length,won:!!p.won,host:p.id===room.host})),
    you:me ? {id:me.id,name:me.name,hand:me.hand} : null, turn:room.turn, claimSelected:!!room.claimSelected, claimRank:room.claimSelected?ranks[room.claim]:null, claimName:room.claimSelected?rankNames[ranks[room.claim]]:null, rankOptions:ranks.map(rank=>({rank,name:rankNames[rank]})), pile:room.pile.length, passCount:room.passCount||0,
    lastPlay:room.lastPlay ? {name:room.players.find(p=>p.id===room.lastPlay.player)?.name || 'Player',count:room.lastPlay.cards.length,claim:room.lastPlay.claim,rank:ranks[room.lastPlay.rank]} : null,
    log:room.log.slice(-10), chat:room.chat.slice(-40), lastResult:room.lastResult || null, lastResultKind:room.lastResultKind||null, lastResultPlayer:room.lastResultPlayer||null, winner:room.winner || null };
}
function sendRoom(room) { for (const c of room.clients) { const p=publicRoom(room,c.player); c.res.write(`event: state\ndata: ${JSON.stringify(p)}\n\n`); } }
function addLog(room, text) { room.log.push(text); if(room.log.length>30)room.log.shift(); }
function canAct(room, player) { return !player.won && !(player.hand.length===0 && room.lastPlay?.player===player.id); }
function advanceTurn(room, fromIndex) { for(let step=1;step<=room.players.length;step++){const i=(fromIndex+step)%room.players.length;if(canAct(room,room.players[i])){room.turn=i;return;}} }
function markWinner(room, player) { if(player && !player.hand.length && !player.won){player.won=true;addLog(room,`${player.name} has no cards left and wins!`);if(room.players.every(x=>x.won)){room.phase='finished';room.winner=player.name;}} }
function shuffledDeck() { const d=[]; for(const rank of ranks) for(const suit of suits)d.push({rank,suit}); for(let i=d.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[d[i],d[j]]=[d[j],d[i]];} return d; }
function fail(res, status, error) { json(res,status,{error}); }
async function body(req) { let raw=''; for await(const part of req) raw+=part; try{const v=raw?JSON.parse(raw):{};return v&&typeof v==='object'?v:{};}catch{return {};}}

const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,`http://${req.headers.host||'localhost'}`);
  if(req.method==='GET' && url.pathname==='/api/health') return json(res,200,{ok:true,rooms:rooms.size});
  if(req.method==='POST' && url.pathname==='/api/create'){
    const b=await body(req), name=String(b.name||'You').trim().slice(0,20)||'You', roomName=String(b.roomName||'Game night').trim().slice(0,28)||'Game night';
    const limit=Math.max(2,Math.min(10,Number(b.limit)||8)); const player={id:id(),name,hand:[],ready:true};
    let c; do{c=code()}while(rooms.has(c));
    const room={code:c,name:roomName,limit,timer:String(b.timer||'45 seconds'),host:player.id,players:[player],phase:'lobby',claim:0,turn:0,pile:[],lastPlay:null,log:[`${name} opened the table.`],chat:[],lastResult:null,clients:new Set(),winner:null}; rooms.set(c,room); return json(res,201,{code:c,player:player.id});
  }
  if(req.method==='POST' && url.pathname==='/api/join'){
    const b=await body(req), room=rooms.get(String(b.code||'').trim().toUpperCase()); if(!room)return fail(res,404,'Room not found. Check the code.');
    if(room.phase!=='lobby')return fail(res,409,'This game has already started.'); if(room.players.length>=room.limit)return fail(res,409,'This room is full.');
    const name=String(b.name||'Player').trim().slice(0,20)||'Player'; if(room.players.some(p=>p.name.toLowerCase()===name.toLowerCase()))return fail(res,409,'That name is already at this table.');
    const player={id:id(),name,hand:[],ready:false}; room.players.push(player); addLog(room,`${name} joined the table.`); sendRoom(room); return json(res,201,{code:room.code,player:player.id});
  }
  if(req.method==='GET' && url.pathname==='/api/state'){
    const room=rooms.get((url.searchParams.get('code')||'').toUpperCase()), player=url.searchParams.get('player'); if(!room||!room.players.some(p=>p.id===player))return fail(res,404,'Room or player not found.'); return json(res,200,publicRoom(room,player));
  }
  if(req.method==='GET' && url.pathname==='/api/events'){
    const room=rooms.get((url.searchParams.get('code')||'').toUpperCase()), player=url.searchParams.get('player'); if(!room||!room.players.some(p=>p.id===player))return fail(res,404,'Room or player not found.');
    res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache','connection':'keep-alive','access-control-allow-origin':'*'}); const client={res,player}; room.clients.add(client); res.write(`event: state\ndata: ${JSON.stringify(publicRoom(room,player))}\n\n`); req.on('close',()=>room.clients.delete(client)); return;
  }
  if(req.method==='POST' && url.pathname==='/api/action'){
    const b=await body(req), room=rooms.get(String(b.code||'').toUpperCase()); if(!room)return fail(res,404,'Room not found.'); const p=room.players.find(x=>x.id===b.player); if(!p)return fail(res,403,'Player not found.');
    if(b.action==='chat') { const message=String(b.message||'').trim().slice(0,300); if(!message)return fail(res,400,'Write a message first.'); room.chat.push({name:p.name,message,at:Date.now()}); if(room.chat.length>80)room.chat.shift(); sendRoom(room); return json(res,200,{ok:true}); }
    if(b.action==='ready') { if(room.phase!=='lobby')return fail(res,409,'Game already started.'); p.ready=!!b.ready; addLog(room,`${p.name} ${p.ready?'is ready':'is not ready'}.`); sendRoom(room); return json(res,200,{ok:true}); }
    if(b.action==='start'){
      if(p.id!==room.host)return fail(res,403,'Only the host can start.'); if(room.phase!=='lobby')return fail(res,409,'Game already started.'); if(room.players.length<2)return fail(res,409,'At least 2 players are needed.'); if(room.players.some(x=>!x.ready))return fail(res,409,'Wait for everyone to be ready.');
      const deck=shuffledDeck(); room.players.forEach(x=>x.hand=[]); deck.forEach((card,i)=>room.players[i%room.players.length].hand.push(card)); room.phase='playing'; room.turn=room.players.findIndex(x=>x.hand.some(c=>c.rank==='A'&&c.suit==='♠')); room.claim=0; room.claimSelected=false; room.passCount=0; room.pile=[]; room.lastPlay=null; room.log=[]; addLog(room,'Cards dealt. '+room.players[room.turn].name+' has the Ace of Spades and starts by choosing a rank.'); sendRoom(room); return json(res,200,{ok:true});
    }
    if(room.phase!=='playing')return fail(res,409,'The game has not started.'); if(p.won)return fail(res,409,'You have already won. Watch the game continue.');
    if(b.action==='setRank'){
      if(room.players[room.turn]?.id!==p.id)return fail(res,409,'It is not your turn to choose the rank.'); if(room.lastPlay)return fail(res,409,'A play is already waiting to be checked or followed.'); const choice=String(b.rank||'').toUpperCase(); const rankIndex=ranks.indexOf(choice); if(rankIndex<0)return fail(res,400,'Choose a valid rank from A to K.'); room.claim=rankIndex; room.claimSelected=true; room.lastResult=null; room.lastResultKind=null; room.lastResultPlayer=null; addLog(room,`${p.name} chose ${rankNames[choice]}. Everyone must claim ${rankNames[choice]} until the next check.`); sendRoom(room); return json(res,200,{ok:true});
    }
    if(b.action==='play'){
      if(room.players[room.turn].id!==p.id)return fail(res,409,'It is not your turn.'); if(!room.claimSelected)return fail(res,409,'Choose the rank for this round first.');
      if(room.lastPlay){const accepted=room.players.find(x=>x.id===room.lastPlay.player);markWinner(room,accepted);}
      const indexes=[...new Set((Array.isArray(b.cards)?b.cards:[]).map(Number))].filter(n=>Number.isInteger(n)&&n>=0&&n<p.hand.length).sort((a,z)=>z-a); if(!indexes.length||indexes.length>4)return fail(res,400,'Choose 1 to 4 cards.');
      const cards=indexes.map(i=>p.hand[i]); for(const i of indexes)p.hand.splice(i,1); const rank=ranks[room.claim], claim=`${cards.length} × ${rankNames[rank]} (${rank})`; room.pile.push(...cards); room.lastPlay={player:p.id,cards,claim,rank:room.claim}; room.passCount=0; addLog(room,`${p.name} put ${cards.length} card${cards.length===1?'':'s'} face down, claiming ${rankNames[rank]}.`); advanceTurn(room,room.turn); sendRoom(room); return json(res,200,{ok:true});
    }
    if(b.action==='challenge'){
      if(!room.lastPlay)return fail(res,409,'There is no card to check.'); if(room.players[room.turn]?.id!==p.id)return fail(res,409,'It is not your turn to check.'); if(room.lastPlay.player===p.id)return fail(res,409,'You cannot check your own play.');
      const last=room.lastPlay, liar=last.cards.some(c=>c.rank!==ranks[last.rank]), playedBy=room.players.find(x=>x.id===last.player), loser=liar?playedBy:p, nextPlayer=liar?p:playedBy; loser.hand.push(...room.pile); room.lastResult=liar?`BLUFF CAUGHT · ${playedBy.name} pakda gaya — lund le liya.`:`CHECK · ${p.name} takes the pile.`; room.lastResultKind=liar?'BLUFF CAUGHT':'CHECK'; room.lastResultPlayer=loser.name; addLog(room,liar?`${playedBy.name}  LAWDA PAKDA GYA MDRCHOD SALA😂😂😂 ${p.name} starts the next round.`:`${p.name} checked ${playedBy.name}'s play. ${p.name} GAND M DAALE INKO. ${playedBy.name} starts the next round.`); room.pile=[]; room.lastPlay=null; room.claimSelected=false; room.passCount=0;
      if(!liar)markWinner(room,playedBy); const nextIndex=room.players.indexOf(nextPlayer); if(nextPlayer.won)advanceTurn(room,nextIndex);else room.turn=nextIndex; sendRoom(room); return json(res,200,{ok:true});
    }
    if(b.action==='pass'){
      if(room.players[room.turn]?.id!==p.id)return fail(res,409,'It is not your turn to pass.'); if(!room.claimSelected)return fail(res,409,'Choose the rank for this round first.'); room.passCount=(room.passCount||0)+1; const passedIndex=room.turn; addLog(room,`${p.name} passed (${room.passCount}/${room.players.length}).`);
      const activeCount=room.players.filter(x=>canAct(room,x)).length; if(room.passCount>=activeCount){if(room.lastPlay)markWinner(room,room.players.find(x=>x.id===room.lastPlay.player));room.pile=[];room.lastPlay=null;room.claimSelected=false;room.passCount=0;room.turn=passedIndex;room.lastResult=`Everyone passed. ${p.name} starts the next round.`;room.lastResultKind='ALL PASSED';room.lastResultPlayer=p.name;addLog(room,`Everyone passed. The board is clear; ${p.name} starts the next round and chooses a rank.`);}else advanceTurn(room,passedIndex);
      sendRoom(room);return json(res,200,{ok:true});
    }
    if(b.action==='accept'){
      if(!room.lastPlay)return fail(res,409,'There is no play to accept.'); if(room.players[room.turn]?.id!==p.id)return fail(res,409,'It is not your turn.'); if(room.lastPlay.player===p.id)return fail(res,409,'Wait for another player.');
      const played=room.players.find(x=>x.id===room.lastPlay.player); room.lastPlay=null; markWinner(room,played); addLog(room,`${p.name} accepted the play. The table stays on ${ranks[room.claim]}.`); sendRoom(room); return json(res,200,{ok:true});
    }
    return fail(res,400,'Unknown action.');
  }
  if(req.method==='GET'){
    const name=url.pathname==='/'?'index.html':url.pathname.slice(1);
    if(!PUBLIC_FILES.has(name))return fail(res,404,'Not found.');
    fs.readFile(path.join(ROOT,name),(err,data)=>{if(err){res.writeHead(404);res.end('Not found');return;}res.writeHead(200,{'content-type':MIME[path.extname(name)]});res.end(data);}); return;
  }
  fail(res,404,'Not found.');
});
setInterval(()=>{for(const room of rooms.values())for(const c of room.clients)c.res.write(': ping\n\n');},20000);
server.listen(PORT,'0.0.0.0',()=>console.log(`Bluff Club running at http://127.0.0.1:${PORT}`));
