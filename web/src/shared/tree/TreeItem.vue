<script setup lang="ts">

const emit = defineEmits<{
    onClicked: [unknown],
    onDismissed: [unknown]
}>();
</script>
<template>
    <div>
        <slot></slot>
    </div>
    <button
        class="regex-button"
        type="button"
    >
        <span class="regex-icon" />
    </button>
</template>
<style>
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