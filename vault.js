const VaultCrypto = {
  masterPin: null,
  SALT: new TextEncoder().encode('CardCommand-Local-Vault-v1'),

  isUnlocked() {
    return Boolean(this.masterPin);
  },

  setPin(pin) {
    this.masterPin = pin;
  },

  lock() {
    this.masterPin = null;
  },

  async deriveKey(pin) {
    const keyMaterial = await window.crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(pin),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );

    return window.crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: this.SALT,
        iterations: 100000,
        hash: 'SHA-256'
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  },

  toBase64(bytes) {
    let binary = '';
    bytes.forEach(b => { binary += String.fromCharCode(b); });
    return btoa(binary);
  },

  fromBase64(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  },

  async encryptCardSecrets(secretObj, pin = this.masterPin) {
    if (!pin) throw new Error('Master Vault PIN is required to encrypt.');
    const key = await this.deriveKey(pin);
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(JSON.stringify(secretObj));

    const cipherBuffer = await window.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      encoded
    );

    return {
      vault_cipher: this.toBase64(new Uint8Array(cipherBuffer)),
      vault_iv: this.toBase64(iv)
    };
  },

  async decryptCardSecrets(vault_cipher, vault_iv, pin = this.masterPin) {
    if (!vault_cipher || !vault_iv) return null;
    if (!pin) throw new Error('Vault is locked');

    const key = await this.deriveKey(pin);
    const iv = this.fromBase64(vault_iv);
    const cipherBytes = this.fromBase64(vault_cipher);

    const decryptedBuffer = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      cipherBytes
    );

    return JSON.parse(new TextDecoder().decode(decryptedBuffer));
  },

  formatCardNumber(raw) {
    const digits = (raw || '').replace(/\D/g, '');
    return digits.replace(/(.{4})/g, '$1 ').trim();
  }
};