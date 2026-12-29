import { QdrantClient } from "@qdrant/js-client-rest";
import "dotenv/config";

const client = new QdrantClient({
    url: process.env.QDRANT_HOST,
    apiKey: process.env.QDRANT_API_KEY,
});

const { exists } = await client.collectionExists("items");
if (!exists) {
    await client.createCollection("items", {
        vectors: { size: 384, distance: "Cosine" },
    });
}

const menuItems = [
    ["Be yourself; everyone else is already taken.", "Oscar Wilde", 179510, []],

    ["So many books, so little time.", "Frank Zappa", 153378, ["books", "humor"]],

    ["Without music, life would be a mistake.", "Friedrich Nietzsche", 74887, ["music", "philosophy"]],

    ["You only live once, but if you do it right, once is enough.", "Mae West", 119945, ["humor", "life"]]
];

const points = menuItems.map((menuItem, idx) => ({
    id: idx,
    vector: {
        text: `${menuItem[0]} ${menuItem[1]}`,
        model: "sentence-transformers/all-MiniLM-L6-v2",
    },
    payload: {
        item_name: menuItem[0],
        description: menuItem[1],
        price: menuItem[2],
        category: menuItem[3],
    },
}));

await client.upsert("items", { points, wait: true });
console.log(`Indexed ${points.length} menu items in Qdrant.`);



