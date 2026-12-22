import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { memoryBankServer, openDotsMemoryBank } from './memory-bank-server.js';

// Run by Claude Code (see docs/MEMORY-BANK.md). Settings:
//   OPENDOTS_URL         where OpenDots runs (default http://127.0.0.1:4310)
//   OPENDOTS_TOKEN       the owner token, only if OpenDots has OWNER_TOKEN set
//   MEMORY_BANK_SPACE    the Space's name or id (default "Memory bank")
const bank = openDotsMemoryBank({
  url: process.env.OPENDOTS_URL || 'http://127.0.0.1:4310',
  token: process.env.OPENDOTS_TOKEN || undefined,
  space: process.env.MEMORY_BANK_SPACE || 'Memory bank',
});
// stdout carries the protocol, so anything else goes to stderr.
await memoryBankServer(bank).connect(new StdioServerTransport());
console.error('memory-bank connector ready');
