// argon2id with the OWASP minimum settings (19 MiB, 2 passes). Bun's default uses 64 MiB,
// which made logins take seconds each on a small server under load. Old hashes still verify:
// the settings are stored inside each hash.
export function hashPassword(password: string){
    return Bun.password.hash(password, { algorithm: "argon2id", memoryCost: 19456, timeCost: 2 })
}
