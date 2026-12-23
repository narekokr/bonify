export interface Config {
  port: number;
  bankingApiBaseUrl: string;
  bankingApiKey: string;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var ${name}`);
  return value;
}

export function loadConfig(): Config {
  return {
    port: Number(process.env.PORT ?? 3000),
    bankingApiBaseUrl: required('BANKING_API_BASE_URL').replace(/\/+$/, ''),
    bankingApiKey: required('BANKING_API_KEY'),
  };
}
