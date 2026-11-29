// node chat/twitch.check.mjs — parsing and the connection logic with a fake socket (no network).
import assert from 'node:assert/strict';
import { channelName, parseLine, createInbox, connectTwitch } from './twitch.mjs';
import { chatNote } from './chat.mjs';

assert.equal(channelName('#Some_Name'), 'some_name');
for (const bad of ['', 'a b', 'x\r\nJOIN #y', 'a'.repeat(26), undefined]) assert.equal(channelName(bad), null);

const msg = text => `:amy!amy@amy.tmi.twitch.tv PRIVMSG #show :${text}`;
assert.deepEqual(parseLine(msg('that is a B :)')), { user: 'amy', text: 'that is a B :)' });
assert.deepEqual(parseLine('@color=#fff ' + msg('hi')), { user: 'amy', text: 'hi' });
assert.equal(parseLine(msg('\x01ACTION waves\x01')).text, 'waves');
assert.equal(parseLine(msg('a'.repeat(199) + '😀')).text.length, 200);
assert.ok(parseLine(msg('a'.repeat(199) + '😀')).text.isWellFormed());
assert.equal(parseLine(msg('   ')), null);
assert.equal(parseLine(':tmi.twitch.tv 001 justinfan1 :Welcome'), null);
assert.equal(parseLine(':tmi.twitch.tv NOTICE #show :PRIVMSG #show :fake'), null);

const inbox = createInbox(2);
['a', 'b', 'c'].forEach(inbox.add);
assert.deepEqual(inbox.take(), ['b', 'c']);
assert.deepEqual(inbox.take(), []);

// a real viewer has no bot role
const note = chatNote([{ user: 'amy', text: 'hi' }]);
assert.match(note, /real viewer/);
assert.doesNotMatch(note, /undefined/);

const sockets = [];
class Fake {
  constructor() { this.sent = []; this.on = {}; sockets.push(this); }
  addEventListener(type, fn) { this.on[type] = fn; }
  send(line) { this.sent.push(line); }
  close() { this.on.close(); }
}
const got = [];
const twitch = connectTwitch('#Show', m => got.push(m), { Socket: Fake, retryMs: 1, log: () => {} });
const ws = sockets[0];
ws.on.open();
assert.match(ws.sent[0], /^NICK justinfan\d+\r\n$/);
assert.equal(ws.sent[1], 'JOIN #show\r\n');
ws.on.message({ data: `:justinfan1.tmi.twitch.tv 366 justinfan1 #show :End of /NAMES list\r\nPING :tmi.twitch.tv\r\n${msg('yo')}\r\n` });
await twitch.joined;
assert.deepEqual(got, [{ user: 'amy', text: 'yo' }]);
assert.equal(ws.sent[2], 'PONG :tmi.twitch.tv\r\n');

// the server asks for a reconnect: a new socket opens; close() stops for good
ws.on.message({ data: ':tmi.twitch.tv RECONNECT\r\n' });
await new Promise(r => setTimeout(r, 20));
assert.equal(sockets.length, 2);
twitch.close();
await new Promise(r => setTimeout(r, 20));
assert.equal(sockets.length, 2);

// read-only: nothing but the login, the join and the keep-alive is ever sent
assert.ok(sockets.flatMap(s => s.sent).every(l => /^(NICK|JOIN|PONG)\b/.test(l)));

console.log('twitch ok');
