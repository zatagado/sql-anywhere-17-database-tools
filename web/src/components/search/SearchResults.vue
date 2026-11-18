<script setup lang="ts">
const props = defineProps<{
    items: unknown[]
}>();

const emit = defineEmits<{
    onItemClicked: [unknown]
}>();

function itemClicked(item: unknown) {
    emit('onItemClicked', item);
}

function itemDismissed(item: unknown) {
    // TODO remove from the object
}

</script>
<template>
    <CollapsibleTreeItem
        v-for="(item, index) in items"
        :key="index"
        :this="item"
        :children="item.children"
        @on-item-clicked="itemClicked"
        @on-dismissed="itemDismissed"
    />
</template>