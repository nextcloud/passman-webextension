<script lang="ts">
    import Icon from "svelte-awesome/components/Icon.svelte";
    import { times, plus } from "svelte-awesome/icons";
    import { i18n } from "~/lib/i18n";
    import { DoorhangerService } from "~/services/frontend/DoorhangerService";
    import type { DoorhangerOffer } from "~/services/frontend/DoorhangerMatchService";
    import {
        DEFAULT_DOORHANGER_SETTINGS,
        type DoorhangerSettings
    } from "~/lib/doorhanger/doorhangerSettings";
    import type { SelectableVault } from "~/entrypoints/background/messages/getSyncedVaults";
    import type { DecryptedPartialCredentialData } from "~/entrypoints/background/messages/getPartiallyDecryptedFilteredCredentialsList";
    import { logger } from "~/services/ConsoleLoggingService";

    type Props = {
        offer: Extract<DoorhangerOffer, { show: true }>;
        settings?: DoorhangerSettings;
        /** All synced vaults, default vault first. */
        vaults?: SelectableVault[];
        onClose: () => void;
    };

    let {
        offer,
        settings = DEFAULT_DOORHANGER_SETTINGS,
        vaults = [],
        onClose
    }: Props = $props();

    let selectedKey = $state<string | null>(null);
    /** Vault to save a new credential in. */
    let selectedVaultGuid = $state<string | null>(null);
    /** With multiple vaults, saving a new credential instead of an update requires to choose the vault first. */
    let saveAsNew = $state(false);
    let isBusy = $state(false);
    let errorMessage = $state("");

    // or may hide it entirely? keept it for now as a middle ground
    const maskPassword = (password: string): string => {
        if (!password) {
            return "";
        }
        if (password.length <= 2) {
            return "•".repeat(password.length);
        }
        return `${password[0]}${"•".repeat(Math.min(password.length - 2, 10))}${password[password.length - 1]}`;
    };

    const candidateLabel = (candidate: DecryptedPartialCredentialData): string => {
        const identity = [candidate.username, candidate.email].filter(Boolean).join(" / ");
        const label = candidate.label?.trim() || i18n.getMessage("doorhanger_unnamed_credential");
        return [label, identity, vaults.length > 1 ? candidate.vaultName : ""].filter(Boolean).join(" — ");
    };

    // sync selection whenever a new offer is shown
    $effect(() => {
        selectedKey = offer.preselectedKey;
        selectedVaultGuid = vaults[0]?.guid ?? null;
        saveAsNew = false;
        errorMessage = "";
    });

    const hasUpdateCandidates = $derived(offer.updateCandidates.length > 0);
    const isUpdateMode = $derived(hasUpdateCandidates && !saveAsNew);
    const showVaultSelect = $derived(!isUpdateMode && vaults.length > 1);
    /** Only relevant for saving a new credential, an update always targets an existing one. */
    const uncheckedVaultsWarning = $derived(
        !isUpdateMode && offer.uncheckedVaultNames.length > 0
            ? i18n.getMessage("doorhanger_unchecked_vaults", [offer.uncheckedVaultNames.join(", ")])
            : ""
    );
    /** Vaults that are not in the uncheckedVaultNames list, when being in insert mode; contains all vaults when being in update mode. */
    const vaultsWithoutUnchecked = $derived(
        isUpdateMode
            ? vaults
            : vaults.filter((vault) => !offer.uncheckedVaultNames.includes(vault.name))
    );
    const title = $derived(
        isUpdateMode
            ? i18n.getMessage("doorhanger_update_title")
            : i18n.getMessage("doorhanger_save_title")
    );
    const identityPreview = $derived(
        [offer.pending.username, offer.pending.email].filter(Boolean).join(" · ")
    );
    const maskedPassword = $derived(maskPassword(offer.pending.password));
    const layout = $derived(settings.layout ?? DEFAULT_DOORHANGER_SETTINGS.layout);
    const gravity = $derived(settings.gravity ?? DEFAULT_DOORHANGER_SETTINGS.gravity);
    const isTopRow = $derived(layout === "topRow");

    const dismiss = async () => {
        if (isBusy) {
            return;
        }
        await DoorhangerService.clearPending();
        onClose();
    };

    const saveNew = async () => {
        if (isBusy) {
            return;
        }
        if (isUpdateMode && vaults.length > 1) {
            errorMessage = "";
            saveAsNew = true;
            return;
        }
        const vault = vaults.find((item) => item.guid === selectedVaultGuid);
        isBusy = true;
        errorMessage = "";
        try {
            const result = await DoorhangerService.addFromPending(
                offer.pending,
                vault && { connectionId: vault.connectionId, vaultGuid: vault.guid }
            );
            if (result.status) {
                onClose();
            } else {
                errorMessage = result.errorMessage || i18n.getMessage("failed_to_save_credential");
            }
        } catch (error) {
            logger.error("[Doorhanger] add failed", error);
            errorMessage = i18n.getMessage("failed_to_save_credential");
        }
        isBusy = false;
    };

    const updateSelected = async () => {
        const candidate = offer.updateCandidates.find((item) => item.key === selectedKey);
        if (isBusy || !candidate) {
            return;
        }
        isBusy = true;
        errorMessage = "";
        try {
            const result = await DoorhangerService.updateFromPending(offer.pending, candidate);
            if (result.status) {
                onClose();
            } else {
                errorMessage = result.errorMessage || i18n.getMessage("failed_to_save_credential");
            }
        } catch (error) {
            logger.error("[Doorhanger] update failed", error);
            errorMessage = i18n.getMessage("failed_to_save_credential");
        }
        isBusy = false;
    };
</script>

<div
    id="passman_doorhanger"
    class:layout-card={layout === "card"}
    class:layout-topRow={isTopRow}
    class:gravity-top-right={gravity === "top-right"}
    class:gravity-top-left={gravity === "top-left"}
    class:gravity-bottom-right={gravity === "bottom-right"}
    class:gravity-bottom-left={gravity === "bottom-left"}
    role="dialog"
    aria-label={title}
>
    {#if isTopRow}
        <div class="doorhanger-inner">
            <div class="doorhanger-compact-info">
                <span class="doorhanger-title">{title}</span>
                <span class="doorhanger-sep" aria-hidden="true">·</span>
                <span class="doorhanger-subtitle" title={offer.pending.url}>{offer.pending.label}</span>
                {#if identityPreview}
                    <span class="doorhanger-sep" aria-hidden="true">·</span>
                    <span class="doorhanger-preview-identity">{identityPreview}</span>
                {/if}
                <span class="doorhanger-sep" aria-hidden="true">·</span>
                <span class="doorhanger-preview-password">{maskedPassword}</span>
            </div>

            {#if isUpdateMode}
                <select
                    id="doorhanger-credential-select"
                    class="doorhanger-select"
                    bind:value={selectedKey}
                    disabled={isBusy || offer.updateCandidates.length === 1}
                    aria-label={i18n.getMessage("doorhanger_select_credential")}
                    title={i18n.getMessage("doorhanger_select_credential")}
                >
                    {#each offer.updateCandidates as candidate (candidate.key)}
                        <option value={candidate.key}>{candidateLabel(candidate)}</option>
                    {/each}
                </select>
            {/if}

            {#if showVaultSelect}
                <select
                    id="doorhanger-vault-select"
                    class="doorhanger-select"
                    bind:value={selectedVaultGuid}
                    disabled={isBusy}
                    aria-label={i18n.getMessage("select_vault")}
                    title={i18n.getMessage("select_vault")}
                >
                    {#each vaultsWithoutUnchecked as vault (vault.guid)}
                        <option value={vault.guid}>{vault.name}</option>
                    {/each}
                </select>
            {/if}

            {#if uncheckedVaultsWarning}
                <p class="doorhanger-warning" title={uncheckedVaultsWarning}>{uncheckedVaultsWarning}</p>
            {/if}

            {#if errorMessage}
                <p class="doorhanger-error" title={errorMessage}>{errorMessage}</p>
            {/if}

            <div class="doorhanger-actions">
                {#if isUpdateMode}
                    <button
                        type="button"
                        class="doorhanger-btn primary"
                        onclick={updateSelected}
                        disabled={isBusy || !selectedKey}
                    >
                        {i18n.getMessage("update")}
                    </button>
                {/if}
                <button
                    type="button"
                    class="doorhanger-btn {isUpdateMode ? 'secondary' : 'primary'}"
                    onclick={saveNew}
                    disabled={isBusy}
                    title={isUpdateMode ? i18n.getMessage("save") : undefined}
                    aria-label={isUpdateMode ? i18n.getMessage("save") : undefined}
                >
                    {#if isUpdateMode}
                        <Icon data={plus} scale={1.2}/>
                    {:else}
                        {i18n.getMessage("save")}
                    {/if}
                </button>
                {#if saveAsNew}
                    <button
                        type="button"
                        class="doorhanger-btn secondary"
                        onclick={() => { saveAsNew = false; errorMessage = ""; }}
                        disabled={isBusy}
                    >
                        {i18n.getMessage("cancel")}
                    </button>
                {/if}
            </div>

            <button
                type="button"
                class="doorhanger-close"
                title={i18n.getMessage("doorhanger_dismiss")}
                aria-label={i18n.getMessage("doorhanger_dismiss")}
                onclick={dismiss}
                disabled={isBusy}
            >
                <Icon data={times} scale={1.0}/>
            </button>
        </div>
    {:else}
        <div class="doorhanger-inner">
            <div class="doorhanger-body">
                <div class="doorhanger-header">
                    <div>
                        <h2 class="doorhanger-title">{title}</h2>
                        <p class="doorhanger-subtitle" title={offer.pending.url}>{offer.pending.label}</p>
                    </div>
                    <button
                        type="button"
                        class="doorhanger-close"
                        title={i18n.getMessage("doorhanger_dismiss")}
                        aria-label={i18n.getMessage("doorhanger_dismiss")}
                        onclick={dismiss}
                        disabled={isBusy}
                    >
                        <Icon data={times} scale={1.0}/>
                    </button>
                </div>

                <div class="doorhanger-preview">
                    {#if identityPreview}
                        <div class="doorhanger-preview-identity">{identityPreview}</div>
                    {/if}
                    <div class="doorhanger-preview-password">{maskedPassword}</div>
                </div>

                {#if isUpdateMode}
                    <label class="doorhanger-select-label" for="doorhanger-credential-select">
                        {i18n.getMessage("doorhanger_select_credential")}
                    </label>
                    <select
                        id="doorhanger-credential-select"
                        class="doorhanger-select"
                        bind:value={selectedKey}
                        disabled={isBusy || offer.updateCandidates.length === 1}
                    >
                        {#each offer.updateCandidates as candidate (candidate.key)}
                            <option value={candidate.key}>{candidateLabel(candidate)}</option>
                        {/each}
                    </select>
                {/if}

                {#if showVaultSelect}
                    <label class="doorhanger-select-label" for="doorhanger-vault-select">
                        {i18n.getMessage("vault")}
                    </label>
                    <select
                        id="doorhanger-vault-select"
                        class="doorhanger-select"
                        bind:value={selectedVaultGuid}
                        disabled={isBusy}
                    >
                        {#each vaultsWithoutUnchecked as vault (vault.guid)}
                            <option value={vault.guid}>{vault.name}</option>
                        {/each}
                    </select>
                {/if}

                {#if uncheckedVaultsWarning}
                    <p class="doorhanger-warning">{uncheckedVaultsWarning}</p>
                {/if}

                {#if errorMessage}
                    <p class="doorhanger-error">{errorMessage}</p>
                {/if}
            </div>

            <div class="doorhanger-actions">
                {#if isUpdateMode}
                    <button
                        type="button"
                        class="doorhanger-btn primary"
                        onclick={updateSelected}
                        disabled={isBusy || !selectedKey}
                    >
                        {i18n.getMessage("update")}
                    </button>
                {/if}
                <button
                    type="button"
                    class="doorhanger-btn {isUpdateMode ? 'secondary' : 'primary'}"
                    onclick={saveNew}
                    disabled={isBusy}
                >
                    {#if isUpdateMode}
                        <Icon data={plus} scale={1.3}/>
                    {:else}
                        {i18n.getMessage("save")}
                    {/if}
                </button>
                {#if saveAsNew}
                    <button
                        type="button"
                        class="doorhanger-btn secondary"
                        onclick={() => { saveAsNew = false; errorMessage = ""; }}
                        disabled={isBusy}
                    >
                        {i18n.getMessage("cancel")}
                    </button>
                {/if}
                <button
                    type="button"
                    class="doorhanger-btn ghost"
                    onclick={dismiss}
                    disabled={isBusy}
                >
                    {i18n.getMessage("doorhanger_dismiss")}
                </button>
            </div>
        </div>
    {/if}
</div>
