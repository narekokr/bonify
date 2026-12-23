import { buildApp } from './app';
import { HttpBankingApi } from './banking/client';
import { loadConfig } from './config';
import { InMemoryStore } from './store';

const config = loadConfig();
const app = buildApp(new HttpBankingApi(config.bankingApiBaseUrl, config.bankingApiKey), new InMemoryStore());

await app.listen({ port: config.port, host: '0.0.0.0' });
