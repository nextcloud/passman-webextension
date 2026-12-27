<script lang="ts">
    import Select from 'svelte-select';
    import Icon from "svelte-awesome/components/Icon.svelte";
    import refresh from "svelte-awesome/icons/refresh";
    import Card from "~/spa_partials/Card.svelte";
    import CustomInputField from "~/spa_partials/FormElements/CustomInputField.svelte";
    import OnClickButton from "~/spa_partials/InteractionElements/OnClickButton.svelte";
    import NotyService from "~/services/frontend/NotyService";
    import type { VaultScope } from "~/services/ExtensionSettingsService";
    import type { SyncedVaultInfo } from "~/services/SyncedVaultService";
    import type { UpdateSyncedVaultsRequest } from "@/entrypoints/background/messages/updateSyncedVaults";
    import { sendMessage } from "@/entrypoints/background/messaging";
    import { i18n } from "~/lib/i18n";
    import { logger } from "~/services/ConsoleLoggingService";

    type VaultItem = { guid: string, name: string };
    type Props = {
        /** All vaults available on the server for the active connection. */
        serverVaults: VaultItem[];
        /** All synced vaults of the active connection, default vault first. */
        syncedVaults: SyncedVaultInfo[];
        vaultScope: VaultScope;
        /** Called after the synced vaults or the scope have been changed, to reload the props. */
        onChanged: () => Promise<void>;
    };

    let { serverVaults, syncedVaults, vaultScope, onChanged }: Props = $props();

    const additionalVaults = $derived(syncedVaults.slice(1));
    const availableVaults = $derived(
        serverVaults.filter((vault) => !syncedVaults.some((synced) => synced.guid === vault.guid))
    );

    let selectedVault = $state<VaultItem | null>(null);
    let password = $state<string | null>(null);
    /** Set while the password of an already synced vault is edited, instead of adding a new one. */
    let editedVault = $state<VaultItem | null>(null);
    let errorMessage = $state('');
    let busy = $state(false);

    const targetVault = $derived(editedVault ?? selectedVault);

    const resetForm = () => {
        selectedVault = null;
        editedVault = null;
        password = null;
        errorMessage = '';
    };

    /** @returns an error message, or null on success */
    const update = async (request: UpdateSyncedVaultsRequest): Promise<string | null> => {
        busy = true;
        try {
            const response = await sendMessage('updateSyncedVaults', request);
            if (!response.status) {
                return response.errorMessage ?? i18n.getMessage('unknown_error');
            }
            await onChanged();
            NotyService.notySuccess(i18n.getMessage('settings_updated_successfully'));
            return null;
        } catch (exception) {
            logger.error('[AdditionalVaults]', exception);
            return i18n.getMessage('unknown_error');
        } finally {
            busy = false;
        }
    };

    const updateWithNotification = async (request: UpdateSyncedVaultsRequest) => {
        const error = await update(request);
        if (error) {
            NotyService.notyError(error);
        } else {
            resetForm();
        }
    };

    const saveVault = async () => {
        if (!targetVault || !password || busy) {
            return;
        }
        const error = await update({ action: 'upsert', guid: targetVault.guid, password });
        if (error) {
            errorMessage = error;
        } else {
            resetForm();
        }
    };

    const removeVault = (vault: VaultItem) => {
        if (confirm(i18n.getMessage('additional_vault_remove_confirm', [vault.name]))) {
            void updateWithNotification({ action: 'remove', guid: vault.guid });
        }
    };

    const editPassword = (vault: VaultItem) => {
        resetForm();
        editedVault = { guid: vault.guid, name: vault.name };
    };
</script>

<Card additionalClasses="text-left space-y-3 w-full">
    <h3 class="text-base font-medium text-primary-light-text dark:text-primary-dark-text">
        {i18n.getMessage('additional_vaults')}
    </h3>
    <p class="text-sm text-gray-600 dark:text-gray-400">
        {i18n.getMessage('additional_vaults_desc')}
    </p>

    {#if additionalVaults.length > 0}
        <ul class="divide-y divide-gray-200 dark:divide-gray-600" id="additional_vaults_list">
            {#each additionalVaults as vault (vault.guid)}
                <li class="py-3 flex flex-col gap-2">
                    <div class="font-medium break-all">{vault.name}</div>
                    <div class="flex flex-wrap gap-2">
                        <OnClickButton small={true} disabled={busy}
                                       callback={() => updateWithNotification({ action: 'promote', guid: vault.guid })}>
                            {i18n.getMessage('additional_vault_make_default')}
                        </OnClickButton>
                        <OnClickButton small={true} disabled={busy} callback={() => editPassword(vault)}>
                            {i18n.getMessage('additional_vault_change_password')}
                        </OnClickButton>
                        <OnClickButton small={true} disabled={busy} callback={() => removeVault(vault)}
                                       additionalClasses="text-red-600">
                            {i18n.getMessage('server_connection_remove')}
                        </OnClickButton>
                    </div>
                </li>
            {/each}
        </ul>

        <div>
            <label for="vault_scope" class="text-sm font-medium text-primary-light-text dark:text-primary-dark-text block mb-2">
                {i18n.getMessage('vault_scope_label')}
            </label>
            <select id="vault_scope" value={vaultScope} disabled={busy}
                    class="select select-bordered max-w-xs !h-8 !min-h-0 dark:bg-neutral border border-gray-300 rounded-lg"
                    onchange={(event) => updateWithNotification({
                        action: 'setScope',
                        scope: event.currentTarget.value as VaultScope
                    })}>
                <option value="all">{i18n.getMessage('all_vaults')}</option>
                <option value="default">{i18n.getMessage('vault_scope_default')}</option>
            </select>
            <p class="text-xs text-gray-500 mt-1">{i18n.getMessage('vault_scope_desc')}</p>
        </div>
    {/if}

    {#if editedVault || availableVaults.length > 0}
        <form class="flex flex-col gap-2" onsubmit={(event) => { event.preventDefault(); void saveVault(); }}>
            {#if editedVault}
                <p class="text-sm font-medium break-all">{editedVault.name}</p>
            {:else}
                <label for="additional_vault_select" class="text-sm font-medium text-primary-light-text dark:text-primary-dark-text block">
                    {i18n.getMessage('additional_vault_add')}
                </label>
                {#key availableVaults}
                    <Select
                        id="additional_vault_select"
                        disabled={busy}
                        multiple={false}
                        label="name"
                        itemId="guid"
                        items={availableVaults}
                        bind:value={selectedVault}
                        --height="38px"
                    />
                {/key}
            {/if}
            {#if targetVault}
                <CustomInputField id="additional_vault_password" label={i18n.getMessage('vault_password')}
                                  bind:value={password} type="password"/>
            {/if}
            {#if errorMessage}
                <p class="text-red-600">{errorMessage}</p>
            {/if}
            {#if targetVault}
                <div class="flex flex-wrap gap-2">
                    <OnClickButton disabled={!password || busy} callback={saveVault}>
                        {#if busy}
                            <Icon data={refresh} scale={1.3} spin={true}/>
                        {:else}
                            {i18n.getMessage('save')}
                        {/if}
                    </OnClickButton>
                    <OnClickButton disabled={busy} callback={resetForm}>
                        {i18n.getMessage('cancel')}
                    </OnClickButton>
                </div>
            {/if}
        </form>
    {:else}
        <p class="text-sm text-gray-500">{i18n.getMessage('additional_vaults_none_available')}</p>
    {/if}
</Card>
