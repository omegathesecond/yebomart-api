/** Shared category spelling, used at every catalogue and inventory write boundary. */
export const PRODUCT_CATEGORY_GROUPS:Record<string,string[]>={
 'Spices & Seasonings':['Spice','Spices','Seasoning','Seasonings','Spices and Seasoning','Spices and Seasonings','Spices & Herbs','Herbs & Spices','Herbs and Seasonings'],
 'Condiments & Sauces':['Condiment','Condiments','Sauce','Sauces','Condiments and Sauces','Sauces and Condiments'],
 'Bread & Bakery':['Bakery','Bread and Bakery'],
 'Baking & Cooking':['Cooking and Baking','Baking and Cooking'],
 'Grains & Rice':['Grains and Rice'],
 'Cereals':['Cereal'],
 'Spreads':['Spread'],
 'Beverages':['Beverage','Drinks','Drink'],
 'Canned Goods':[], 'Canned Seafood':[], 'Canned Soup':[], 'Coffee':[], 'Coffee Creamer':[],
 'Health & Wellness':[], 'Hot Beverages':[], 'Household':[], 'Household Pest Control':[],
 'Ice Cream':[], 'Pantry':[], 'Pasta & Noodles':[], 'Stationery':[],
};
const key=(value:string)=>value.trim().replace(/&/g,' and ').replace(/[\s-]+/g,' ').toLowerCase();
const names=new Map(Object.entries(PRODUCT_CATEGORY_GROUPS).flatMap(([name,aliases])=>[name,...aliases].map(alias=>[key(alias),name])));
export function canonicalProductCategory(value:string){const clean=value.trim().replace(/\s+/g,' ');return names.get(key(clean))||clean;}
