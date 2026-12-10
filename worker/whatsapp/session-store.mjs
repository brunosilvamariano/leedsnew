import {
  createHash,
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export function encryptArchive(bytes, secret) {
  if (!secret || secret.length < 32)
    throw new Error("Chave de sessão indisponível.");
  const key = createHash("sha256")
    .update("bizpeek-whatsapp-archive\0" + secret)
    .digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}
export function decryptArchive(bytes, secret) {
  const key = createHash("sha256")
    .update("bizpeek-whatsapp-archive\0" + secret)
    .digest();
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
}
export function sessionStore(db, secret, dataDir) {
  const valid = (session) => {
    if (!/^RemoteAuth-bizpeek$/.test(session))
      throw new Error("Sessão inválida.");
  };
  return {
    async sessionExists({ session }) {
      valid(session);
      return Boolean(
        (
          await db.query(
            'SELECT 1 FROM "WhatsappSessionArchive" WHERE "id"=$1',
            [session],
          )
        ).rowCount,
      );
    },
    async save({ session }) {
      valid(session);
      const bytes = await readFile(path.join(dataDir, session + ".zip"));
      if (bytes.length > 64 * 1024 * 1024)
        throw new Error("Sessão excedeu o limite.");
      await db.query(
        'INSERT INTO "WhatsappSessionArchive" ("id","encrypted") VALUES ($1,$2) ON CONFLICT ("id") DO UPDATE SET "encrypted"=EXCLUDED."encrypted", "updatedAt"=NOW()',
        [session, encryptArchive(bytes, secret)],
      );
    },
    async extract({ session, path: destination }) {
      valid(session);
      if (path.resolve(destination) !== path.resolve(dataDir, session + ".zip"))
        throw new Error("Destino inválido.");
      const { rows } = await db.query(
        'SELECT "encrypted" FROM "WhatsappSessionArchive" WHERE "id"=$1',
        [session],
      );
      if (!rows[0]) throw new Error("Sessão não encontrada.");
      await writeFile(destination, decryptArchive(rows[0].encrypted, secret), {
        mode: 0o600,
      });
    },
    async delete({ session }) {
      valid(session);
      await db.query('DELETE FROM "WhatsappSessionArchive" WHERE "id"=$1', [
        session,
      ]);
    },
  };
}
