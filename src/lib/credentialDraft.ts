import type { DecryptedCredentialInterface } from "@binsky/passman-client-ts/lib/Interfaces/Credential/DecryptedCredentialInterface";
import type Credential from "@binsky/passman-client-ts/lib/Model/Credential";

/**
 * Keeps the user input of a not yet saved credential, but binds it to the vault of another new credential.
 * Not possible anymore once a file has been uploaded, since files are encrypted with the key of the previous vault.
 */
export function moveCredentialDraft(
    draft: DecryptedCredentialInterface,
    target: Credential,
): DecryptedCredentialInterface {
    return {
        ...draft,
        user_id: target.user_id,
        vault_id: target.vault_id,
    };
}
