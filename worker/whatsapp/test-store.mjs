import assert from "node:assert/strict";
import { encryptArchive, decryptArchive } from "./session-store.mjs";
const secret = "isolated-test-archive-key-01234567890123456789";
const bytes = Buffer.from("dados fictícios da sessão");
const encrypted = encryptArchive(bytes, secret);
assert.deepEqual(decryptArchive(encrypted, secret), bytes);
assert(!encrypted.includes(bytes));
assert.throws(() => decryptArchive(encrypted, secret + "different"));
const tampered = Buffer.from(encrypted);
tampered[30] ^= 1;
assert.throws(() => decryptArchive(tampered, secret));
assert.throws(() => encryptArchive(bytes, "short"));
console.log(
  "Armazenamento: criptografia, autenticação e rejeição de alteração aprovados.",
);
