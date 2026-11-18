<script setup lang="ts">
import { ref } from 'vue';
import SearchBar from './SearchBar.vue';

const tree = ref<unknown>();

function searchTermChanged(newValue: string | undefined, oldValue: string | undefined) {

}

function openObject(object: unknown) {

}

function createResultTree() {
    tree = undefined;
}

window.addEventListener('message', (event) => {
    const message = event.data;

    switch(message.type) {
        case 'onSearchResults': {
            // TODO create the tree structure so it can be put in results.
            break;
        }
    }
});
</script>
<template>
    <SearchBar class="search-view"
        @on-search-term-changed="searchTermChanged">
        <button
            class="regex-button"
            type="button"
            title="Use Regular Expression"
            aria-label="Use Regular Expression"
        >
            <span class="regex-icon" />
        </button>
    </SearchBar>
    <SearchResults :items="tree" @on-item-clicked="openObject"/>
</template>

<style scoped>
.search-view {
    margin: 0 var(--vscode-spacing-size80) 0 var(--vscode-spacing-size80);
    padding-top: 6px;
    padding-bottom: 6px;
}

.regex-button {
    align-items: center;
    align-self: center;
    background: transparent;
    border: none;
    color: var(--vscode-input-foreground);
    display: flex;
    height: 22px;
    justify-content: center;
    margin-right: 2px;
    padding: 3px;
    width: 22px;
}

.regex-button:hover {
    background: var(--vscode-toolbar-hoverBackground);
}

.regex-button:focus-visible {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: -1px;
}

.regex-icon {
    background-color: currentColor;
    height: 16px;
    mask-image: url('../../../resources/regex.svg');
    mask-position: center;
    mask-repeat: no-repeat;
    mask-size: contain;
    width: 16px;
}
</style>
