<script setup lang="ts">
import { ref, useTemplateRef, watch } from 'vue';

const emit = defineEmits<{
    onSearchTermChanged: [newValue: string | undefined, oldValue: string | undefined]
}>();

const searchInputElement = useTemplateRef<HTMLInputElement>('search-input')

const searchTerm = ref<string | undefined>('');
const currentPlaceholder = ref<string>('Search');

let raiseOnSearchTermChanged: boolean = true;
let raiseOnSearchTermChangedTimer: ReturnType<typeof setTimeout> | undefined;
const clearRaiseOnSearchTermChangedTimer = () => {
    if (raiseOnSearchTermChangedTimer !== undefined) {
        clearTimeout(raiseOnSearchTermChangedTimer);
        raiseOnSearchTermChangedTimer = undefined;
    }
};

const startRaiseOnSearchTermChangedTimer = () => {
    clearRaiseOnSearchTermChangedTimer();
    raiseOnSearchTermChangedTimer = setTimeout(() => {
        raiseOnSearchTermChanged = true;
    }, 50);
};

function moveCursorToEnd() {
    setTimeout(() => {
        const length = searchInputElement.value?.value.length || 0;
        searchInputElement.value?.setSelectionRange(length, length);
    });
}

let historyIndex = 0;
const history: (string | undefined)[] = [];

watch(searchTerm, (newValue, oldValue) => {
    if (!raiseOnSearchTermChanged) return;

    historyIndex = history.length;

    emit('onSearchTermChanged', newValue, oldValue);
});

function historyUp() {
    if (historyIndex === 0) {
        return;
    }

    if (historyIndex === history.length && searchTerm.value !== '') {
        history.push(searchTerm.value);
    }

    historyIndex--;
    raiseOnSearchTermChanged = false;
    startRaiseOnSearchTermChangedTimer();
    searchTerm.value = history[historyIndex];
    moveCursorToEnd();
}

function historyDown() {
    if (historyIndex === history.length) {
        if (searchTerm.value !== '') {
            history.push(searchTerm.value);
        }
        else {
            return;
        }
    }

    historyIndex++;
    raiseOnSearchTermChanged = false;
    startRaiseOnSearchTermChangedTimer();
    searchTerm.value = history[historyIndex] ?? '';
    moveCursorToEnd();
}

function keyDown(event: KeyboardEvent) {
    if (event.key === 'ArrowUp') {
        historyUp();
    } else if (event.key === 'ArrowDown') {
        historyDown();
    }
}

// TODO switching to the tab should focus the input box

</script>
<template>
    <div class="">
        <div class="inputbox">
            <textarea
                class="input"
                ref="search-input"
                v-model="searchTerm"
                :placeholder="currentPlaceholder"
                @focus="currentPlaceholder = 'Search (⇅ for history)'"
                @blur="currentPlaceholder = 'Search'"
                @keydown="keyDown"
                type="search"
            />
            <slot></slot>
        </div>
    </div>
</template>

<style scoped>
.inputbox {
    display: flex;
    overflow: hidden;
    background-color: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent);
    border-radius: var(--vscode-cornerRadius-small);
}

.inputbox:focus-within {
    outline-width: 1px;
    outline-style: solid;
    outline-offset: -1;
    outline-color: var(--vscode-focusBorder);
    opacity: 1;
}

textarea {
    background-color: inherit;
    border: none;
    color: var(--vscode-input-foreground);
    height: 24px;
    width: calc(100%);
    padding: 3px 0 3px 6px;
    outline: none;
    resize: none;
    scrollbar-width: none;
    white-space: nowrap;
    font-size: 13px; 
}

textarea::placeholder {
  color: var(--vscode-input-placeholderForeground);
  opacity: 1;
}
</style>