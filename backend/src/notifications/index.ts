import { config } from '../config.js';
import { MetaCloudProvider, NullProvider, type WhatsAppProvider } from './provider.js';

export function createProvider(): WhatsAppProvider {
  if (config.WHATSAPP_PROVIDER === 'meta') {
    return new MetaCloudProvider({
      apiVersion: config.WHATSAPP_API_VERSION,
      phoneNumberId: config.WHATSAPP_PHONE_NUMBER_ID,
      accessToken: config.WHATSAPP_ACCESS_TOKEN,
    });
  }
  return new NullProvider();
}
