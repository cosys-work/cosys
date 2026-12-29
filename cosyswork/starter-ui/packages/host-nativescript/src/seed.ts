/**
 * The device's secret key. iOS keeps it in the keychain. Android's Keystore holds keys but no other
 * secrets, so there a Keystore key that never leaves it encrypts the seed, and only the result is stored.
 */
import { ApplicationSettings, isAndroid } from '@nativescript/core';
import { SecureStorage } from '@nativescript/secure-storage';

// Android's own classes, which NativeScript puts in reach. Add `@nativescript/types` for their types.
declare const android: any, java: any, javax: any;

const NAME = 'device-seed';

function cipher(mode: 'ENCRYPT_MODE' | 'DECRYPT_MODE', iv?: unknown) {
  const store = java.security.KeyStore.getInstance('AndroidKeyStore');
  store.load(null);
  let key = store.getKey(NAME, null);
  if (!key) {
    if (mode === 'DECRYPT_MODE') throw new Error('The key that protects this device is gone.');
    const { KeyProperties, KeyGenParameterSpec } = android.security.keystore;
    const maker = javax.crypto.KeyGenerator.getInstance('AES', 'AndroidKeyStore');
    maker.init(
      new KeyGenParameterSpec.Builder(NAME, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(['GCM']).setEncryptionPaddings(['NoPadding']).setKeySize(256).build(),
    );
    key = maker.generateKey();
  }
  const made = javax.crypto.Cipher.getInstance('AES/GCM/NoPadding');
  if (iv) made.init(javax.crypto.Cipher[mode], key, new javax.crypto.spec.GCMParameterSpec(128, iv));
  else made.init(javax.crypto.Cipher[mode], key);
  return made;
}

const onAndroid = {
  read(): string | null {
    const kept = ApplicationSettings.getString(NAME);
    if (!kept) return null;
    const [iv, sealed] = kept.split('.').map((part) => android.util.Base64.decode(part, android.util.Base64.NO_WRAP));
    return String(new java.lang.String(cipher('DECRYPT_MODE', iv).doFinal(sealed), 'UTF-8'));
  },
  keep(seed: string): boolean {
    const sealing = cipher('ENCRYPT_MODE');
    const sealed = sealing.doFinal(new java.lang.String(seed).getBytes('UTF-8'));
    const text = (bytes: unknown) => android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP);
    ApplicationSettings.setString(NAME, `${text(sealing.getIV())}.${text(sealed)}`);
    return ApplicationSettings.flush();
  },
};

const onIos = {
  read: (): string | null => new SecureStorage().getSync({ key: NAME }) ?? null,
  keep: (seed: string): boolean => new SecureStorage().setSync({ key: NAME, value: seed }),
};

export const seedStore = isAndroid ? onAndroid : onIos;
