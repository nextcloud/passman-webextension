<script lang="ts">
    import { onMount } from "svelte";
    import SyncedVaultService, { type SyncedVaultInfo } from "~/services/SyncedVaultService";
    import VaultSelect from "~/spa_partials/FormElements/VaultSelect.svelte";
    import { moveCredentialDraft } from "~/lib/credentialDraft";
    import PassmanClientService from "~/services/PassmanClientService";
    import Loading from "~/spa_components/Loading.svelte";
    import type Vault from "@binsky/passman-client-ts/lib/Model/Vault";
    import NotyService from "~/services/frontend/NotyService";
    import Credential from "@binsky/passman-client-ts/lib/Model/Credential";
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

    let pageIsLoading = true;
    let lockSaveButton = false;
    let vault: Vault | null = null;
    let vaultInfos: SyncedVaultInfo[] = [];
    let selectedVaultGuid = '';
    let vaultIsLoading = false;
    /** Uploaded files are encrypted with the key of the selected vault, so the vault cannot be changed afterwards. */
    let fileUploadStarted = false;
    let credential: Credential | null = null;
    let credentialData: DecryptedCredentialInterface | null = null;
    let selectedSection: CREDENTIAL_EDIT_SECTIONS = CREDENTIAL_EDIT_SECTIONS.GENERAL;

    logger.debug("Credential add");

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
        if (await credential.save()) {
            vault?.credentials.push(credential);
            NotyService.notySuccess(i18n.getMessage('credential_created'));
            push('/home');
        } else {
            NotyService.notyError(i18n.getMessage('credential_create_error'));
        }
        lockSaveButton = false;
    }

    /**
     * Load the vault and bind the credential to it. Already entered data is kept.
     * If the vault cannot be loaded, the credential stays bound to the previous vault.
     */
    const selectVault = async (vaultGuid: string): Promise<void> => {
        const vaultInfo = vaultInfos.find((info) => info.guid === vaultGuid);
        const popupPassmanClient = await PassmanClientService.getPopupPassmanClient();
        if (!vaultInfo || !popupPassmanClient || fileUploadStarted) {
            return;
        }

        vaultIsLoading = true;
        try {
            const loadResult = await SyncedVaultService.loadVault(popupPassmanClient, vaultInfo, {
                cached: true,
                refreshIfEmpty: 'cached',
                refetchIfLocked: true
            });
            if (loadResult.status !== 'unlocked') {
                NotyService.notyError(loadResult.status === 'wrong_password'
                    ? i18n.getMessage('could_not_decrypt_vault')
                    : i18n.getMessage('could_not_get_or_decrypt_vault'));
            } else if (!fileUploadStarted) {
                vault = loadResult.vault;
                credential = new Credential(vault, popupPassmanClient.server);
                credentialData = credentialData ? moveCredentialDraft(credentialData, credential) : credential.exportData();
                selectedVaultGuid = vaultGuid;
            }
        } finally {
            vaultIsLoading = false;
        }
    };

    const onVaultSelected = async (vaultGuid: string) => {
        const previousVaultGuid = selectedVaultGuid;
        // reflect the selection immediately, to be able to revert it
        selectedVaultGuid = vaultGuid;
        await selectVault(vaultGuid);
        if (vault?.guid !== vaultGuid) {
            selectedVaultGuid = previousVaultGuid;
        }
    };

    onMount(() => {
        PassmanClientService.getPopupPassmanClient().then(async (popupPassmanClient) => {
            if (popupPassmanClient) {
                SyncedVaultService.getVaultInfos('all').then(async (_vaultInfos) => {
                    vaultInfos = _vaultInfos;
                    if (vaultInfos.length === 0) {
                        logger.error("No default vault info found");
                        // I don't think we need a special translated error message here, because this is an internal error, that should really never happen
                        NotyService.notyError(i18n.getMessage('credential_create_error'));
                        pageIsLoading = false;
                        return;
                    }
                    try {
                        // the default vault
                        await selectVault(vaultInfos[0].guid);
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
                               disabled={lockSaveButton || vaultIsLoading}>
                    {#if lockSaveButton}
                        <Icon data={refresh} scale={1.3} spin="{true}"/>
                    {:else}
                        <Icon data={save} scale={1.3}/>
                    {/if}
                </OnClickButton>
                <FlexibleSectionsButtonLayout openSection={openSection} credential={credential} />
            </div>
            <div class="flex flex-col p-5">
                {#if vaultInfos.length > 1}
                    <div class="mb-4">
                        <label for="credential_vault" class="text-sm font-medium text-primary-light-text dark:text-primary-dark-text block mb-2">
                            {i18n.getMessage('vault')}
                        </label>
                        <VaultSelect
                            id="credential_vault"
                            {vaultInfos}
                            value={selectedVaultGuid}
                            onSelect={onVaultSelected}
                            disabled={fileUploadStarted || vaultIsLoading || lockSaveButton}
                        />
                        {#if fileUploadStarted}
                            <p class="text-xs text-gray-500 mt-1">{i18n.getMessage('vault_locked_by_file_hint')}</p>
                        {/if}
                    </div>
                {/if}
                {#if credentialData}
                    {#if selectedSection === CREDENTIAL_EDIT_SECTIONS.GENERAL}
                        <EditGeneral bind:credentialData/>
                    {/if}
                    {#if selectedSection === CREDENTIAL_EDIT_SECTIONS.FILES}
                        <EditFiles bind:credentialData bind:credential onUploadStarted={() => fileUploadStarted = true}/>
                    {/if}
                    {#if selectedSection === CREDENTIAL_EDIT_SECTIONS.CUSTOM_FIELDS}
                        <EditCustomFields bind:credentialData bind:credential onUploadStarted={() => fileUploadStarted = true}/>
                    {/if}
                    {#if selectedSection === CREDENTIAL_EDIT_SECTIONS.OTP}
                        <EditOTP bind:credentialData />
                    {/if}
                {/if}
            </div>
        {/if}
    </div>
</div>
