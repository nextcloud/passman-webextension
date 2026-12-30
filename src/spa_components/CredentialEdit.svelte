<script lang="ts">
    import { onMount } from "svelte";
    import SyncedVaultService from "~/services/SyncedVaultService";
    import PassmanClientService from "~/services/PassmanClientService";
    import Loading from "~/spa_components/Loading.svelte";
    import type Vault from "@binsky/passman-client-ts/lib/Model/Vault";
    import NotyService from "~/services/frontend/NotyService";
    import type Credential from "@binsky/passman-client-ts/lib/Model/Credential";
    import type { DecryptedCredentialInterface } from "@binsky/passman-client-ts/lib/Interfaces/Credential/DecryptedCredentialInterface";
    import { CREDENTIAL_EDIT_SECTIONS } from "~/lib/Utils";
    import EditGeneral from "~/spa_partials/CredentialEditSections/EditGeneral.svelte";
    import OnClickButton from "~/spa_partials/InteractionElements/OnClickButton.svelte";
    import Icon from "svelte-awesome/components/Icon.svelte";
    import { refresh, save } from "svelte-awesome/icons";
    // @ts-expect-error
    import { push } from "~/Router.svelte";
    import EditCustomFields from "~/spa_partials/CredentialEditSections/EditCustomFields.svelte";
    import EditOTP from "~/spa_partials/CredentialEditSections/EditOTP.svelte";
    import EditFiles from "~/spa_partials/CredentialEditSections/EditFiles.svelte";
    import { i18n } from "~/lib/i18n";
    import { logger } from "~/services/ConsoleLoggingService";
    import FlexibleSectionsButtonLayout from "@/spa_partials/CredentialEditSections/FlexibleSectionsButtonLayout.svelte";

    export let params: { vaultGuid?: string, guid?: string } = {};
    let pageIsLoading = true;
    let lockSaveButton = false;
    let vault: Vault | null = null;
    let credential: Credential | null = null;
    let credentialData: DecryptedCredentialInterface | null = null;
    let selectedSection: CREDENTIAL_EDIT_SECTIONS = CREDENTIAL_EDIT_SECTIONS.GENERAL;

    logger.debug("Credential edit");

    const openSection = (section: CREDENTIAL_EDIT_SECTIONS) => {
        selectedSection = section;
    }

    const saveCredential = async () => {
        if (!credentialData || !credential) {
            logger.error("No credential / credential data found");
            NotyService.notyError(i18n.getMessage('credential_update_error'));
            return;
        }
        if (credentialData.label === null || credentialData.label.length === 0) {
            NotyService.notyError(i18n.getMessage('label_required'));
            return;
        }
        if (credentialData.password === undefined) {
            NotyService.notyError(i18n.getMessage('no_password_match'));
            return;
        }
        if (credential.password !== credentialData.password) {
            credentialData.compromised = false;
        }
        lockSaveButton = true;

        credential.updateData(credentialData);
        if (await credential.update()) {
            NotyService.notySuccess(i18n.getMessage('credential_updated'));
            push('/home');
        } else {
            NotyService.notyError(i18n.getMessage('credential_update_error'));
        }
        lockSaveButton = false;
    }

    onMount(() => {
        logger.debug(params);
        PassmanClientService.getPopupPassmanClient().then(async (popupPassmanClient) => {
            if (popupPassmanClient) {
                SyncedVaultService.getVaultInfos('all').then(async (vaultInfos) => {
                    const vaultInfo = vaultInfos.find((info) => info.guid === params.vaultGuid);
                    if (!vaultInfo) {
                        logger.error("No vault info found");
                        // I don't think we need a special translated error message here, because this is an internal error, that should really never happen
                        NotyService.notyError(i18n.getMessage('credential_update_error'));
                        pageIsLoading = false;
                        return;
                    }
                    if (!params.guid) {
                        logger.error("No credential guid found");
                        // todo: may we need a custom error message here
                        NotyService.notyError(i18n.getMessage('credential_update_error'));
                        pageIsLoading = false;
                        return;
                    }
                    try {
                        const loadResult = await SyncedVaultService.loadVault(popupPassmanClient, vaultInfo, {
                            cached: true,
                            refreshIfEmpty: 'cached',
                            refetchIfLocked: true
                        });
                        if (loadResult.status === 'unlocked') {
                            vault = loadResult.vault;

                            credential = vault.getCredentialByGuid(params.guid) ?? null;
                            if (credential === undefined) {
                                // it seems the local vault does not contain a credential with the requested guid, try to refresh vault
                                await vault.refresh();
                                credential = vault.getCredentialByGuid(params.guid) ?? null;
                            }
                            if (credential) {
                                await credential.refresh();
                                credentialData = credential.exportData();
                            } else {
                                NotyService.notyError(i18n.getMessage('could_not_find_selected_credential'));
                            }
                        } else if (loadResult.status === 'failed') {
                            NotyService.notyError(i18n.getMessage('could_not_get_or_decrypt_vault'));
                        } else {
                            NotyService.notyError(i18n.getMessage('could_not_decrypt_vault'));
                        }
                    } catch (exception) {
                        logger.error(exception);
                        NotyService.notyError(i18n.getMessage('could_not_get_or_decrypt_vault'));
                    }
                    pageIsLoading = false;
                });
            } else {
                logger.error("no passman client for you");
                pageIsLoading = false;
            }
        });
    });
</script>

<div class="h-full overflow-y-auto flex flex-col">
    <div>
        {#if pageIsLoading}
            <Loading/>
        {:else}
            <div class="w-full flex items-center gap-2 border-b p-2 bg-white">
                <OnClickButton callback={saveCredential} title="{i18n.getMessage('save')}"
                               additionalClasses="shrink-0"
                               disabled={lockSaveButton}>
                    {#if lockSaveButton}
                        <Icon data={refresh} scale={1.3} spin="{true}"/>
                    {:else}
                        <Icon data={save} scale={1.3}/>
                    {/if}
                </OnClickButton>
                <FlexibleSectionsButtonLayout openSection={openSection} credential={credential} />
            </div>
            <div class="flex flex-col p-5">
                {#if credentialData}
                    {#if selectedSection === CREDENTIAL_EDIT_SECTIONS.GENERAL}
                        <EditGeneral bind:credentialData/>
                    {/if}
                    {#if selectedSection === CREDENTIAL_EDIT_SECTIONS.FILES}
                        <EditFiles bind:credentialData bind:credential/>
                    {/if}
                    {#if selectedSection === CREDENTIAL_EDIT_SECTIONS.CUSTOM_FIELDS}
                        <EditCustomFields bind:credentialData bind:credential/>
                    {/if}
                    {#if selectedSection === CREDENTIAL_EDIT_SECTIONS.OTP}
                        <EditOTP bind:credentialData />
                    {/if}
                {/if}
            </div>
        {/if}
    </div>
</div>
