// One rendezvous per paired phone. Payloads stay with the sender until a
// different, active camera confirms release. Only a short label crosses early.
const { randomUUID } = require("node:crypto");
const lease = 4500;
const lifetime = 10000;
function airHandoff(peer, side, input, now = Date.now()) {
  const other = side === "phone" ? "desktop" : "phone";
  const room = peer.air ||= {};
  const stale = () => { throw Error("Gesture session ended. Turn Air Handoff on again."); };
  const offer = room.offer;
  if (offer && (now >= offer.until || now - room[offer.from].seen > lease ||
      (!offer.released && now - room[offer.to].seen > lease))) delete room.offer;
  if (input.op === "join") {
    delete room.offer;
    room[side] = { key: randomUUID(), seen: now, sending: input.sending === true, tracking:input.tracking!==false };
  } else {
    const me = room[side];
    if (!me || me.key !== input.key || now-me.seen > lease) stale();
    me.seen=now;
    if(input.tracking===true)me.tracking=true;
    if(input.op==="leave"){
      if(!room.offer?.released || room.offer.from===side) delete room.offer;
      me.seen=0;
      return {ok:true};
    }
  }
  const me=room[side], partner=room[other];
  const online=!!partner && now-partner.seen<=lease;
  const ready=online && me.tracking && partner.tracking && me.sending!==partner.sending;
  if(input.op==="grab"){
    if(!me.sending || !ready || room.offer)stale();
    room.offer={from:side,to:other,id:randomUUID(),until:now+lifetime,
      title:String(input.title||"Shared item").slice(0,128)};
  } else if(input.op==="release"){
    const held=room.offer;
    if(!held || held.released || held.id!==input.id || held.to!==side || !ready)stale();
    held.released=true;
    held.until=now+lease;
    return {ok:true};
  } else if(input.op==="claim"){
    const held=room.offer;
    if(!held?.released || held.id!==input.id || held.from!==side)stale();
    delete room.offer;
    return {ok:true};
  } else if(input.op!=="join" && input.op!=="poll")stale();
  return {key:me.key,online,ready,loading:online&&!partner.tracking,offer:room.offer && {
    id:room.offer.id,title:room.offer.title,released:!!room.offer.released,remaining:room.offer.until-now}};
}
module.exports={airHandoff};
