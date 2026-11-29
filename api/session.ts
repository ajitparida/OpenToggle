import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleSessionRequest } from './_lib/sessionCrypto.js';

type VercelIncomingMessage = IncomingMessage & {
  body?: unknown;
};

export default async function handler(req: VercelIncomingMessage, res: ServerResponse) {
  await handleSessionRequest(req, res);
}
