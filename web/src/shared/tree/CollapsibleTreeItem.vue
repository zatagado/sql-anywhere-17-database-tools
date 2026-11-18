<script setup lang="ts">
import TreeItem from './TreeItem.vue';


const props = defineProps<{
    item: unknown,
    childItems: unknown[]
}>();

const emit = defineEmits<{
    onClicked: [unknown]
    onDismissed: [unknown] // This could be parent or the child
}>();

function onClicked(item: unknown) {
    emit('onClicked', item);
}

function onDismissed(item: unknown) {
    emit('onDismissed', item);
}

// TODO maybe sort by line number, or just the result
</script>
<template>
    <!-- TODO need to have an icon indicating the number of matches -->
     <TreeItem @on-clicked="onClicked" @on-dismissed="onDismissed">Name of thing</TreeItem>
     <TreeItem v-for="(childItem, index) in childItems" :key="index">{{ childItem.name }}</TreeItem>
</template>