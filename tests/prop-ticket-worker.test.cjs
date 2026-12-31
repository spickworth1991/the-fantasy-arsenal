const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

let result;
const self = { postMessage: (value) => { result = value; } };
vm.runInNewContext(fs.readFileSync('src/app/prop-lab/propTicketWorker.js', 'utf8'), { self, Date, Math, Number, Set, Map, Infinity });
const makeLeg = (id, gameKey, sportsbookOdds) => ({ id, playerId: id, gameKey, sportsbookOdds, probability: .7, impliedProbability: .55, evidenceScore: .9, market: 'yards', direction: 'over', line: 80, projection: 100, kickoff: '2099-01-01T00:00:00Z' });
const predictions = [makeLeg('a', 'one', -110), makeLeg('b', 'one', 100), makeLeg('c', 'two', -110), makeLeg('d', 'three', -110), makeLeg('e', 'four', null)];
const request = { predictions, selectedGames: ['one', 'two', 'three', 'four'], enabledMarkets: ['yards'], minimumProbability: .6, minimumEvidence: .5, minimumMultiplier: 2, minLegs: 2, maxLegs: 2, lockedIds: [], excludedIds: [], seed: 'test' };
self.onmessage({ data: request });
assert.ok(result.tickets.length);
assert.ok(result.tickets.some((ticket) => ticket.ticketMode === 'same'));
for (const ticket of result.tickets) {
  assert.equal(new Set(ticket.legs.map((leg) => leg.playerId)).size, ticket.legs.length);
  assert.ok(ticket.estimatedMultiplier >= 2);
  assert.ok(ticket.legs.every((leg) => leg.sportsbookOdds != null));
}
self.onmessage({ data: { ...request, lockedIds: ['a', 'b'] } });
assert.ok(result.tickets.some((ticket) => ticket.legs.every((leg) => leg.gameKey === 'one')));
self.onmessage({ data: { ...request, lockedIds: ['a', 'b'], blockedPairs: [['a', 'b']] } });
assert.equal(result.tickets.length, 0);
self.onmessage({ data: { ...request, blockedPairs: [['a', 'c']] } });
assert.ok(result.tickets.every((ticket) => !(['a', 'c'].every((id) => ticket.legs.some((leg) => leg.id === id)))));
self.onmessage({ data: { ...request, minimumMultiplier: 20 } });
assert.equal(result.tickets.length, 0);
self.onmessage({ data: { ...request, minLegs: 3, maxLegs: 3 } });
assert.ok(result.tickets.some((ticket) => ticket.ticketMode === 'multi' && ticket.maxLegsInGame > 1));
self.onmessage({ data: { ...request, minLegs: 2, maxLegs: 25 } });
assert.equal(Math.max(...result.tickets.filter((ticket) => ticket.ticketMode === 'multi').map((ticket) => ticket.legCount)), 4);
assert.ok(result.tickets.every((ticket) => ticket.legCount <= 20));
console.log('Prop ticket compatibility and pricing checks passed.');
