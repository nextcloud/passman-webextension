<script lang="ts">
    import { onMount, untrack } from "svelte";
    import { get } from "svelte/store";
    import { createVirtualizer } from "@tanstack/svelte-virtual";
    // @ts-expect-error
    import { push } from "~/Router.svelte";
    import { externalLink, lock, plus, close } from "svelte-awesome/icons";
    import OnClickButton from "~/spa_partials/InteractionElements/OnClickButton.svelte";
    import Icon from "svelte-awesome/components/Icon.svelte";
    import refresh from "svelte-awesome/icons/refresh";
    import extensionUnlockStateStore, { ExtensionUnlockState } from "~/stores/extensionUnlockStateStore";
    import PassmanClientService from "~/services/PassmanClientService";
    import SyncedVaultService, { type SyncedVaultInfo, type VaultSelection } from "~/services/SyncedVaultService";
    import ExtensionSettingsService, { ExtensionSettingsOptions } from "~/services/ExtensionSettingsService";
    import VaultSelect from "~/spa_partials/FormElements/VaultSelect.svelte";
    import Credential from "@binsky/passman-client-ts/lib/Model/Credential";
    import type Vault from "@binsky/passman-client-ts/lib/Model/Vault";
    import CredentialListElement from "~/spa_partials/InteractionElements/CredentialListElement.svelte";
    import Loading from "~/spa_components/Loading.svelte";
    import LineLoading from "~/spa_components/LineLoading.svelte";
    import {
        GetCredentialsListMessagingFilterType,
        type DecryptedPartialCredentialData,
        type FailedVault,
        type GetCredentialsListMessagingResponse,
        type MalformedFieldDataCredential
    } from "~/entrypoints/background/messages/getPartiallyDecryptedFilteredCredentialsList";
    import type { GetCredentialsForVaultMessagingResponse } from "~/entrypoints/background/messages/getCredentialsForVault";
    import NotyService from "~/services/frontend/NotyService";
    import InternalHrefLinkButton from "~/spa_partials/InteractionElements/InternalHrefLinkButton.svelte";
    import { i18n } from "~/lib/i18n";
    import browser from "webextension-polyfill";
    import { sendMessage } from "@/entrypoints/background/messaging";
    import Utils from "~/lib/Utils";
    import { logger } from "~/services/ConsoleLoggingService";

    /** Collapsed row height including py-1 wrapper padding + card chrome (border/padding + two truncated text lines). */
    const COLLAPSED_ROW_PX = 60;

    let searchInput = $state<string | null>(null);
    let searchInputRef = $state<HTMLInputElement | undefined>(undefined);
    /** Active tab-URL filter; null when inactive / cleared. */
    let urlFilter = $state<string | null>(null);
    let errorMessage = $state<string | null>(null);
    let encryptionErrorSkippedCredentials = $state<GetCredentialsListMessagingResponse['encryptionErrorSkippedCredentials']>([]);
    let malformedFieldDataCredentials = $state<MalformedFieldDataCredential[]>([]);
    let failedVaults = $state<FailedVault[]>([]);
    /** All synced vaults of the active connection, default vault first. */
    let vaultInfos = $state<SyncedVaultInfo[]>([]);
    /** Guid of the vault to list, or 'all'. Initialized from the vault scope setting. */
    let selectedVault = $state('all');
    let listItems = $state<DecryptedPartialCredentialData[]>([]);
    let pageIsLoading = $state(true);
    let manualRefreshInProgress = $state(false);
    /** True from search keystroke through debounce + latest search response. */
    let searchBusy = $state(false);
    let initialLoadIsDone = $state(false);
    let listFetchGeneration = 0;
    const isInPopup = Utils.isInPopup();

    let listScrollEl = $state<HTMLDivElement | undefined>(undefined);
    let expandedKeys = $state<Set<string>>(new Set());
    let hydratedByKey = $state<Map<string, Credential>>(new Map());
    /** Measured expanded heights by credential key; plain Map so scroll remasures do not invalidate Svelte. */
    const sizeByKey = new Map<string, number>();
    const hydratePromisesByKey = new Map<string, Promise<Credential | null>>();

    /** Some known browser built-in URLs that should not be filtered by the URL filter. */
    const noFilterUrls = new Set<string>([
        'about:debugging',
        'about:blank',
        'about:newtab',
        'about:home',
        'about:addons',
        'about:config',
        'about:preferences',
        'chrome://newtab/',
        'chrome://extensions',
    ]);

    const virtualizer = createVirtualizer<HTMLDivElement, HTMLDivElement>({
        count: 0,
        getScrollElement: () => null,
        estimateSize: () => COLLAPSED_ROW_PX,
        overscan: 8,
    });

    /** Keep count/estimates in sync with listItems before paint; $effect alone is one tick late after search. */
    const applyVirtualizerOptions = (
        items: DecryptedPartialCredentialData[],
        scrollEl: HTMLDivElement | undefined = listScrollEl,
        applyResizeToKnownExpandedRows: boolean = false
    ) => {
        const v = get(virtualizer);
        v.setOptions({
            count: items.length,
            getScrollElement: () => scrollEl ?? null,
            // Key size cache by credential key so filter/reorder does not reuse another credential's measured height at the same index.
            getItemKey: (index) => items[index]?.key ?? index,
            estimateSize: (index) => {
                const key = items[index]?.key;
                if (key && sizeByKey.has(key)) {
                    return sizeByKey.get(key)!;
                }
                return COLLAPSED_ROW_PX;
            },
            overscan: 8,
        });

        // Re-apply known expanded sizes at their new indexes after the list identity changes.
        // Run only on effect to avoid running twice on the same list items with our "previous-tick-manual-call".
        if (applyResizeToKnownExpandedRows) {
            for (let index = 0; index < items.length; index++) {
                const size = sizeByKey.get(items[index].key);
                if (size != null) {
                    v.resizeItem(index, size);
                }
            }
        }
    };

    $effect(() => {
        applyVirtualizerOptions(listItems, listScrollEl, true);
    });

    $effect(() => {
        const present = new Set(listItems.map((item) => item.key));
        let removed = false;
        const next = new Set<string>();
        for (const key of expandedKeys) {
            if (present.has(key)) {
                next.add(key);
            } else {
                removed = true;
                sizeByKey.delete(key);
            }
        }
        if (removed) {
            expandedKeys = next;
        }
    });

    /**
     * Measure only expanded rows. Collapsed rows stay on the fixed estimate so ResizeObserver
     * does not thrash scroll while recycling. Ignore no-op height updates to avoid subpixel loops.
     */
    const measureExpandedRow = (node: HTMLDivElement, active: boolean) => {
        let raf = 0;
        const ro = new ResizeObserver(() => {
            cancelAnimationFrame(raf);
            raf = requestAnimationFrame(() => {
                if (!node.isConnected) {
                    return;
                }
                const index = Number(node.dataset.index);
                if (Number.isNaN(index)) {
                    return;
                }
                const key = listItems[index]?.key;
                if (!key || !expandedKeys.has(key)) {
                    return;
                }
                const height = Math.round(node.offsetHeight);
                if (sizeByKey.get(key) === height) {
                    return;
                }
                sizeByKey.set(key, height);
                get(virtualizer).resizeItem(index, height);
            });
        });

        const sync = (shouldMeasure: boolean) => {
            if (shouldMeasure) {
                ro.observe(node);
                return;
            }
            ro.unobserve(node);
            const index = Number(node.dataset.index);
            const key = listItems[index]?.key;
            if (key) {
                sizeByKey.delete(key);
            }
            if (!Number.isNaN(index)) {
                get(virtualizer).resizeItem(index, COLLAPSED_ROW_PX);
            }
        };

        sync(active);
        return {
            update: sync,
            destroy() {
                cancelAnimationFrame(raf);
                ro.disconnect();
            }
        };
    };

    const setHydratedCredential = (key: string, credential: Credential | null) => {
        const next = new Map(hydratedByKey);
        if (credential) {
            next.set(key, credential);
        } else {
            next.delete(key);
        }
        hydratedByKey = next;
    };

    const collapseKey = (key: string) => {
        if (!expandedKeys.has(key)) {
            return;
        }
        const next = new Set(expandedKeys);
        next.delete(key);
        expandedKeys = next;
        sizeByKey.delete(key);
        const index = listItems.findIndex((item) => item.key === key);
        if (index >= 0) {
            get(virtualizer).resizeItem(index, COLLAPSED_ROW_PX);
        }
    };

    /** Unlocked vault instance of this (popup) realm that contains the credential, required to edit or delete it from the list. */
    const loadVaultOfItem = async (item: DecryptedPartialCredentialData) => {
        const popupPassmanClient = await PassmanClientService.getPopupPassmanClient();
        const vaultInfo = await SyncedVaultService.getVaultInfoByRef(item);
        if (!popupPassmanClient || !vaultInfo) {
            return null;
        }
        const loadResult = await SyncedVaultService.loadVault(popupPassmanClient, vaultInfo, {
            // Always prefer memory / shared IndexedDB model store with the option to recreate the vault from cached DTOs
            cached: true,
            refreshIfEmpty: 'network',
            refetchIfLocked: true
        });
        return loadResult.status === 'unlocked' ? loadResult.vault : null;
    };

    const ensureHydrated = (item: DecryptedPartialCredentialData): Promise<Credential | null> => {
        const { key, guid, connectionId, vaultGuid } = item;
        const cached = hydratedByKey.get(key);
        if (cached) {
            return Promise.resolve(cached);
        }

        const inFlight = hydratePromisesByKey.get(key);
        if (inFlight) {
            return inFlight;
        }

        const promise = (async () => {
            try {
                const [vault, response]: [Vault | null, GetCredentialsForVaultMessagingResponse] = await Promise.all([
                    loadVaultOfItem(item),
                    sendMessage('getCredentialsForVault', {
                        getCachedIfPossible: true,
                        guid,
                        vaultRef: { connectionId, vaultGuid }
                    })
                ]);
                if (vault && response.status && response.serializedCredentials.length > 0) {
                    const credential = Credential.fromSerializable(
                        response.serializedCredentials[0],
                        vault,
                        vault.getServer()
                    );
                    setHydratedCredential(key, credential);
                    return credential;
                }

                NotyService.notyError(
                    response.errorMessage ?? i18n.getMessage('could_not_find_selected_credential')
                );
                collapseKey(key);
                return null;
            } catch (e) {
                logger.error(e);
                NotyService.notyError(i18n.getMessage('could_not_find_selected_credential'));
                collapseKey(key);
                return null;
            } finally {
                hydratePromisesByKey.delete(key);
            }
        })();

        hydratePromisesByKey.set(key, promise);
        return promise;
    };

    const toggleExpand = (item: DecryptedPartialCredentialData) => {
        if (expandedKeys.has(item.key)) {
            collapseKey(item.key);
            return;
        }
        const next = new Set(expandedKeys);
        next.add(item.key);
        expandedKeys = next;
        void ensureHydrated(item);
    };

    const resolveListFilter = (): {
        filterType: GetCredentialsListMessagingFilterType,
        filterText: string
    } => {
        // URL mode only while the tab URL filter is active and the user has not typed in search yet
        if (urlFilter && searchInput === null) {
            if (noFilterUrls.has(urlFilter)) {
                // reset urlFilter and proceed like without a URL filter
                urlFilter = null;
            } else {
                return {
                    filterType: GetCredentialsListMessagingFilterType.SEARCH_BY_URL,
                    filterText: urlFilter
                };
            }
        }
        return {
            filterType: GetCredentialsListMessagingFilterType.DEFAULT_SEARCH_FULL_TEXT_LABEL,
            filterText: searchInput ?? ''
        };
    };

    const resolveVaultSelection = (): VaultSelection => {
        const vaultInfo = vaultInfos.find((info) => info.guid === selectedVault);
        return vaultInfo ? { connectionId: vaultInfo.connectionId, vaultGuid: vaultInfo.guid } : 'all';
    };

    const fetchCredentialList = async (
        getCachedIfPossible: boolean,
        options: { showLoading?: boolean, manualRefresh?: boolean } = {}
    ) => {
        const showLoading = options.showLoading ?? false;
        if (showLoading) {
            pageIsLoading = true;
        }
        if (options.manualRefresh) {
            manualRefreshInProgress = true;
        }

        const generation = ++listFetchGeneration;
        const { filterType, filterText } = resolveListFilter();

        try {
            const response: GetCredentialsListMessagingResponse = await sendMessage(
                'getPartiallyDecryptedFilteredCredentialsList',
                {
                    filterText,
                    filterType,
                    getCachedIfPossible,
                    vaults: resolveVaultSelection()
                }
            );

            // if the generation has changed, the list has been refreshed since the request was made, so we can ignore the response
            if (generation !== listFetchGeneration) {
                return;
            }

            failedVaults = response.failedVaults ?? [];
            if (response.status) {
                encryptionErrorSkippedCredentials = response.encryptionErrorSkippedCredentials ?? [];
                malformedFieldDataCredentials = response.malformedFieldDataCredentials ?? [];
                if (response.invalidUrlProvided) {
                    // Opening the popup on an invalid URL to be filtered is not an error, but we handle it by clearing the URL filter.
                    clearUrlFilter();
                } else {
                    listItems = response.decryptedPartialCredentialData;
                    errorMessage = null;
                    // Sync before the next render so getVirtualItems() cannot keep stale out-of-range indexes.
                    applyVirtualizerOptions(listItems);
                    get(virtualizer).scrollToOffset(0);
                }
            } else if (showLoading && !options.manualRefresh) {
                // nothing to list: initial load or another vault has been selected
                listItems = [];
                applyVirtualizerOptions(listItems);
                errorMessage = response.errorMessage ?? i18n.getMessage('could_not_get_or_decrypt_vault');
            } else {
                NotyService.notyError(
                    response.errorMessage ?? i18n.getMessage('unknown_error_refresh_credential_list')
                );
            }
        } catch (exception) {
            if (generation !== listFetchGeneration) {
                return;
            }
            logger.error(exception);
            NotyService.notyError(i18n.getMessage('unknown_error_refresh_credential_list'));
        } finally {
            // only the latest request may clear loading status
            if (generation === listFetchGeneration) {
                pageIsLoading = false;
                manualRefreshInProgress = false;
                searchBusy = false;
            }
        }
    };

    const debouncedFetchFromSearch = Utils.debounce(() => {
        // Re-assert in case a concurrent refresh cleared searchBusy while debounce was pending
        searchBusy = true;
        void fetchCredentialList(true);
    }, 200);

    const lockExtension = () => {
        sendMessage('lockExtension').then(() => {
            extensionUnlockStateStore.set(ExtensionUnlockState.LOCKED);
            vaultInfos = [];
            failedVaults = [];
            listItems = [];
            urlFilter = null;
            searchBusy = false;
            expandedKeys = new Set();
            hydratedByKey = new Map();
            sizeByKey.clear();
            hydratePromisesByKey.clear();
            push('/unlock');
        });
    };

    const refreshCredentialList = (getCachedIfPossible: boolean = false) => {
        void fetchCredentialList(getCachedIfPossible, { showLoading: true, manualRefresh: true });
    };

    /** Stable callback so expanded rows are not invalidated on every virtualizer scroll tick. */
    const onCredChanged = () => {
        refreshCredentialList(true);
    };

    const selectVault = (value: string) => {
        selectedVault = value;
        // never keep results of the previous selection, even if the request fails
        listItems = [];
        applyVirtualizerOptions(listItems);
        encryptionErrorSkippedCredentials = [];
        malformedFieldDataCredentials = [];
        failedVaults = [];
        errorMessage = null;
        void fetchCredentialList(true, { showLoading: true });
    };

    const clearUrlFilter = () => {
        urlFilter = null;
        void fetchCredentialList(true);
    };

    const openOptionsPage = () => {
        browser.runtime.openOptionsPage();
    };

    const openVaultRecoveryToolPage = () => {
        // preselect the first affected vault
        const vaultGuid = (
            failedVaults.find((item) => item.reason === 'wrong_password')
            ?? encryptionErrorSkippedCredentials[0]
            ?? malformedFieldDataCredentials[0]
        )?.vaultGuid;
        // @ts-ignore
        window.open(browser.runtime.getURL('/options.html#/vaultRecovery') + (vaultGuid ? `?vault=${vaultGuid}` : ''), '_blank');
    };

    // After initial load, typing in search clears the URL filter and re-fetches (debounced)
    $effect(() => {
        const input = searchInput;
        if (vaultInfos.length === 0 || !initialLoadIsDone || input === null) {
            return;
        }

        untrack(() => {
            urlFilter = null;
            searchBusy = true;
        });
        debouncedFetchFromSearch();
    });

    onMount(() => {
        searchInputRef?.focus();

        PassmanClientService.getPopupPassmanClient().then(async (popupPassmanClient) => {
            if (popupPassmanClient) {
                // Only filter by the active tab URL in the popup; options page should show all credentials
                if (isInPopup) {
                    try {
                        const activeTabs = await browser.tabs.query({
                            currentWindow: true,
                            active: true
                        });
                        if (Array.isArray(activeTabs) && activeTabs.length !== 0 && activeTabs[0].url) {
                            try {
                                new URL(activeTabs[0].url);
                                urlFilter = activeTabs[0].url;
                            } catch (e) {
                                urlFilter = null;
                            }
                        } else {
                            urlFilter = null;
                        }
                    } catch (e) {
                        urlFilter = null;
                    }
                } else {
                    urlFilter = null;
                }

                try {
                    vaultInfos = await SyncedVaultService.getVaultInfos('all');
                    if (vaultInfos.length > 0) {
                        const vaultScope = await ExtensionSettingsService.getPartialExtensionSettings(ExtensionSettingsOptions.vaultScope, true);
                        selectedVault = vaultScope === 'default' ? vaultInfos[0].guid : 'all';
                        await fetchCredentialList(true, { showLoading: true });
                    } else {
                        errorMessage = i18n.getMessage('no_default_vault_info_found');
                    }
                } catch (exception) {
                    logger.error(exception);
                    errorMessage = i18n.getMessage('could_not_get_or_decrypt_vault');
                }
                pageIsLoading = false;
                initialLoadIsDone = true;
            } else {
                logger.error("no passman client for you");
                pageIsLoading = false;
                initialLoadIsDone = true;
            }
        });
    });
</script>

<div class="h-full overflow-hidden flex flex-col">
    <div class="shrink-0 w-full flex flex-nowrap items-center justify-center space-x-4 border-b border-gray-200 dark:border-gray-500 p-2 bg-white">
        <OnClickButton callback={refreshCredentialList} title={i18n.getMessage('refresh_credential_list')} additionalClasses="w-12"
                       disabled={vaultInfos.length === 0 || manualRefreshInProgress}>
            <Icon data={refresh} scale={1.3} spin={manualRefreshInProgress}/>
        </OnClickButton>
        <InternalHrefLinkButton href="/credential/add" title={i18n.getMessage('create_new_credential')} additionalClasses="w12"
                        disabled={vaultInfos.length === 0}>
            <Icon data={plus} scale={1.3}/>
        </InternalHrefLinkButton>
        <div class="relative">
            <input bind:this={searchInputRef} bind:value={searchInput} placeholder={i18n.getMessage('type_to_search')}
                   class="block border-1 border-b-2 border-gray-200 p-2 focus:outline-none focus:border-b-primary-focus
        bg-blue-50 shadow-sm w-full dark:bg-neutral"
            />
            {#if searchBusy}
                <div class="absolute left-0 right-0 bottom-0 pointer-events-none">
                    <LineLoading additionalStyle="border-radius: 0; background-color: transparent;"/>
                </div>
            {/if}
        </div>
        <OnClickButton callback={lockExtension} title={i18n.getMessage('lock_extension')} additionalClasses="w-12">
            <Icon data={lock} scale={1.3}/>
        </OnClickButton>
        <OnClickButton callback={openOptionsPage} title={i18n.getMessage('open_options_page')} additionalClasses="w-12">
            <Icon data={externalLink} scale={1.2}/>
        </OnClickButton>
    </div>

    {#if vaultInfos.length > 1 || (urlFilter && !pageIsLoading)}
        <div class="shrink-0 flex items-center justify-center gap-2 px-2 pt-2">
            {#if vaultInfos.length > 1}
                <div class="min-w-0">
                    <VaultSelect
                        id="vault_filter"
                        {vaultInfos}
                        value={selectedVault}
                        onSelect={selectVault}
                        includeAll={true}
                    />
                </div>
            {/if}
            {#if urlFilter && !pageIsLoading}
                <button class="shrink-0 whitespace-nowrap text-gray-400 hover:text-gray-600 border border-gray-200 rounded-full px-2 cursor-pointer" onclick={clearUrlFilter}>
                    {i18n.getMessage('clear_tab_url_filter')}
                    <Icon data={close} scale={0.8}/>
                </button>
            {/if}
        </div>
    {/if}

    {#if pageIsLoading}
        <div class="flex-1 min-h-0">
            <Loading/>
        </div>
    {:else}
        <div class="shrink-0 flex flex-col items-center pt-2">
            {#if errorMessage}
                <div class="mt-2 text-red-600">
                    {errorMessage}
                </div>
                {#if errorMessage === i18n.getMessage('could_not_decrypt_vault')}
                    <div class="mt-2 max-w-[24rem] text-center space-y-2">
                        <p class="text-xs text-gray-500">{i18n.getMessage('vault_recovery_entry_hint')}</p>
                        <OnClickButton callback={openVaultRecoveryToolPage} title={i18n.getMessage('vault_recovery_open_tool')}>
                            {i18n.getMessage('vault_recovery_open_tool')}
                        </OnClickButton>
                    </div>
                {/if}
            {/if}
            {#if !errorMessage && failedVaults.length > 0}
                <div class="my-2 max-w-[24rem] text-center space-y-2 px-2" id="failed_vaults">
                    <p class="text-xs text-orange-500">
                        {i18n.getMessage('failed_vaults_hint', [failedVaults.map((item) => item.vaultName).join(', ')])}
                    </p>
                    {#if failedVaults.some((item) => item.reason === 'wrong_password')}
                        <OnClickButton callback={openVaultRecoveryToolPage} title={i18n.getMessage('vault_recovery_open_tool')}>
                            {i18n.getMessage('vault_recovery_open_tool')}
                        </OnClickButton>
                    {/if}
                </div>
            {/if}
            {#if encryptionErrorSkippedCredentials.length > 0 || malformedFieldDataCredentials.length > 0}
                <div class="my-2 max-w-[24rem] text-center space-y-2 px-2">
                    {#if encryptionErrorSkippedCredentials.length > 0}
                        <p class="text-xs text-orange-500">
                            {i18n.getMessage('vault_recovery_skipped_encryption_hint', [String(encryptionErrorSkippedCredentials.length)])}
                        </p>
                        <ul class="text-xs text-gray-400 space-y-0.5">
                            {#each encryptionErrorSkippedCredentials.slice(0, 5) as item (item.vaultGuid + item.guid)}
                                <li class="truncate">{item.label.trim() !== '' ? item.label : item.guid}</li>
                            {/each}
                        </ul>
                    {/if}
                    {#if malformedFieldDataCredentials.length > 0}
                        <p class="text-xs text-orange-500">
                            {i18n.getMessage('vault_recovery_malformed_list_hint', [String(malformedFieldDataCredentials.length)])}
                        </p>
                        <ul class="text-xs text-gray-400 space-y-0.5">
                            {#each malformedFieldDataCredentials.slice(0, 5) as item (item.vaultGuid + item.guid)}
                                <li class="truncate">{item.label.trim() !== '' ? item.label : item.guid} ({item.malformedFields.join(', ')})</li>
                            {/each}
                        </ul>
                    {/if}
                    <OnClickButton callback={openVaultRecoveryToolPage} title={i18n.getMessage('vault_recovery_open_tool')}>
                        {i18n.getMessage('vault_recovery_open_tool')}
                    </OnClickButton>
                </div>
            {/if}
            {#if !errorMessage && listItems.length === 0}
                <span class="text-gray-400 mt-4">
                    {i18n.getMessage('no_matching_credentials')}
                </span>
            {/if}
        </div>

        {#if vaultInfos.length > 0 && listItems.length > 0}
            <div bind:this={listScrollEl} class="flex-1 min-h-0 overflow-y-auto">
                <div
                    class="relative w-full"
                    style="height: {$virtualizer.getTotalSize()}px;"
                >
                    {#each $virtualizer.getVirtualItems() as virtualItem (virtualItem.key)}
                        {@const item = listItems[virtualItem.index]}
                        {#if item}
                            {@const isExpanded = expandedKeys.has(item.key)}
                            <div
                                data-index={virtualItem.index}
                                use:measureExpandedRow={isExpanded}
                                class="absolute top-0 left-0 w-full py-1 [contain:layout_style]"
                                style="transform: translateY({virtualItem.start}px);"
                            >
                                <div class="flex justify-center">
                                    <CredentialListElement
                                        decryptedPartialCredentialData={item}
                                        onCredChangedCallback={onCredChanged}
                                        expanded={isExpanded}
                                        hydratedCredential={hydratedByKey.get(item.key) ?? null}
                                        onToggleExpand={toggleExpand}
                                        ensureHydrated={ensureHydrated}
                                        showVaultName={vaultInfos.length > 1 && selectedVault === 'all'}
                                    />
                                </div>
                            </div>
                        {/if}
                    {/each}
                </div>
            </div>
        {/if}
    {/if}
</div>
