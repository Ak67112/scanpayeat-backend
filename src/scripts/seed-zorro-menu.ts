import { prisma } from '../config/database';
import { v2 as cloudinary } from 'cloudinary';
import { env } from '../config/env';

if (env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET) {
  cloudinary.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
  });
}

async function fetchAndUploadToCloudinary(sourceUrl: string, publicId: string): Promise<string> {
  const response = await fetch(sourceUrl, {
    headers: {
      'User-Agent': 'HotelKadaMenuSeeder/1.0 (https://www.hotelkada.com; contact@hotelkada.com)',
    },
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch ${sourceUrl}: ${response.status} ${response.statusText}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  if (buffer.length < 3000) {
    throw new Error(`Downloaded image too small (${buffer.length} bytes) for ${publicId}`);
  }

  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder: 'scanpayeat/zorro-menu',
        public_id: publicId,
        overwrite: true,
        transformation: [{ width: 800, crop: 'limit', quality: 'auto' }],
      },
      (error, result) => {
        if (error) return reject(error);
        resolve(result?.secure_url || result?.url || sourceUrl);
      }
    );
    uploadStream.end(buffer);
  });
}

const BANNER_SOURCE =
  'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/5a/Jean_Philippe_Patisserie.jpg/960px-Jean_Philippe_Patisserie.jpg';

const ZORRO_MENU = [
  {
    category: 'Signature Specials',
    description: 'Zorro bakery highlights — rich triple chocolate cake and warm Korean cheese buns',
    sortOrder: 1,
    items: [
      {
        name: 'Triple Chocolate Cake',
        price: 160,
        description: 'Decadent three-layer Belgian dark, milk & white chocolate sponge topped with silky chocolate ganache',
        publicId: 'triple-chocolate-cake',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/4/48/Belgian_Chocolate_Fudge_Cake_-_Caff%C3%A8_Nero_2025-09-05.jpg/960px-Belgian_Chocolate_Fudge_Cake_-_Caff%C3%A8_Nero_2025-09-05.jpg',
      },
      {
        name: 'Korean Cheese Bun',
        price: 140,
        description: 'Warm, pillowy Korean bakery bun generously filled with sweet cream cheese & brushed with savory garlic butter',
        publicId: 'korean-cheese-bun',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/5a/Korean_cream_cheese_garlic_bread.jpg/960px-Korean_cream_cheese_garlic_bread.jpg',
      },
    ],
  },
  {
    category: 'Tiramisu',
    description: 'Layered Italian mascarpone cream desserts dusted with cocoa and fresh berry twists',
    sortOrder: 2,
    items: [
      {
        name: 'Tiramisu (Authentic Coffee)',
        price: 160,
        description: 'Classic Italian espresso-soaked savoiardi layered with whipped mascarpone cream and Dutch cocoa dust',
        publicId: 'tiramisu-authentic-coffee',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e7/Classic_Italian_Tiramisu-3_%2829989504485%29.jpg/960px-Classic_Italian_Tiramisu-3_%2829989504485%29.jpg',
      },
      {
        name: 'Blueberry Tiramisu',
        price: 160,
        description: 'Velvety mascarpone cream layered with tangy house-made blueberry compote and delicate sponge',
        publicId: 'blueberry-tiramisu',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/f/fc/Tiramisu_with_blueberries_and_raspberries%2C_July_2011.jpg/960px-Tiramisu_with_blueberries_and_raspberries%2C_July_2011.jpg',
      },
      {
        name: 'Strawberry Tiramisu',
        price: 160,
        description: 'Creamy mascarpone tiramisu infused with sweet macerated strawberries and berry glaze',
        publicId: 'strawberry-tiramisu',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/d/d5/Strawberry_Tiramisu_%282285930824%29.jpg/960px-Strawberry_Tiramisu_%282285930824%29.jpg',
      },
    ],
  },
  {
    category: 'Tresleches (Milk Cake)',
    description: 'Ultra-soft sponge cakes soaked in rich three-milk infusions and topped with whipped cream',
    sortOrder: 3,
    items: [
      {
        name: 'Rosemilk Tresleches',
        price: 160,
        description: 'Signature spongy milk cake soaked in fragrant chilled Madurai rosemilk cream & garnished lightly',
        publicId: 'rosemilk-tresleches',
        sourceUrl:
          'https://upload.wikimedia.org/wikipedia/commons/3/32/Rose_Pistachio_Tub_Cake.jpg',
      },
      {
        name: 'Butter Scotch Tresleches',
        price: 160,
        description: 'Moist three-milk soaked sponge cake infused with golden butterscotch cream & crunchy caramel praline',
        publicId: 'butter-scotch-tresleches',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/f/fc/Butterscotch_cake_with_caramel_dripping_down.jpg/960px-Butterscotch_cake_with_caramel_dripping_down.jpg',
      },
    ],
  },
  {
    category: 'Cheese Cakes',
    description: 'Rich baked & chilled artisan cheesecakes crafted with silky cream cheese',
    sortOrder: 4,
    items: [
      {
        name: 'Chocolate Cheesecake',
        price: 190,
        description: 'Creamy Belgian dark chocolate cheesecake on a crunchy cocoa biscuit crust finished with fudge glaze',
        publicId: 'chocolate-cheesecake',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/5c/Chocolate_cheesecake_with_decoration.jpg/960px-Chocolate_cheesecake_with_decoration.jpg',
      },
      {
        name: 'Lotus Biscoff Cheesecake',
        price: 210,
        description: 'Silky cheesecake layered over caramelized speculoos base, flooded with melted Lotus Biscoff spread & biscuit',
        publicId: 'lotus-biscoff-cheesecake',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/3/30/Lotus_Cheesecake_-_Hundred.jpg/960px-Lotus_Cheesecake_-_Hundred.jpg',
      },
      {
        name: 'Burnt Basque Cheesecake',
        price: 240,
        description: 'San Sebastian style caramelized crust cheesecake with a decadent, custardy, melt-in-the-mouth center',
        publicId: 'burnt-basque-cheesecake',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e0/Burnt_Bake_Cheesecake_Khas_Basque_Spanyol.jpg/960px-Burnt_Bake_Cheesecake_Khas_Basque_Spanyol.jpg',
      },
    ],
  },
  {
    category: 'Milk Shake',
    description: 'Chilled, creamy blended milkshakes and iced café beverages',
    sortOrder: 5,
    items: [
      {
        name: 'Cold Milo',
        price: 130,
        description: 'Chilled, malty chocolate Milo blended with creamy milk and topped with crunchy Milo powder',
        publicId: 'cold-milo',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/0/0e/Iced_Milo.jpg/960px-Iced_Milo.jpg',
      },
      {
        name: 'Cold Coffee',
        price: 130,
        description: 'Rich roasted espresso blended smooth with chilled milk, ice & velvety coffee foam',
        publicId: 'cold-coffee',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/2/27/Iced_Coffee_Cream_Latte_-_CK_Bistro_2024-06-23.jpg/960px-Iced_Coffee_Cream_Latte_-_CK_Bistro_2024-06-23.jpg',
      },
      {
        name: 'Lotus Biscoff Shake',
        price: 140,
        description: 'Thick creamy milkshake blended with caramelized Lotus Biscoff cookie butter, whipped cream & biscuit crumble',
        publicId: 'lotus-biscoff-shake',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/b/bc/Biscoff_Shake_-_The_Vurger_Co.%2C_Brighton.jpg/960px-Biscoff_Shake_-_The_Vurger_Co.%2C_Brighton.jpg',
      },
      {
        name: 'Blueberry Shake',
        price: 140,
        description: 'Refreshing chilled milkshake swirled with sweet wild blueberry compote and creamy vanilla ice cream',
        publicId: 'blueberry-shake',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a3/Blueberry_Milkshake.jpg/960px-Blueberry_Milkshake.jpg',
      },
    ],
  },
  {
    category: 'Brownies',
    description: 'Warm, fudgy chocolate brownies with decadent toppings (Extra ₹10 for Takeaway each)',
    sortOrder: 6,
    items: [
      {
        name: 'Fudge Brownie',
        price: 70,
        description: 'Warm, dense & gooey dark chocolate fudge brownie with a crackly top crust',
        publicId: 'fudge-brownie',
        sourceUrl:
          'https://upload.wikimedia.org/wikipedia/commons/8/8a/-Chocolate_Brownie_-Tasty_-Tempted_-Hot_-Classic.jpg',
      },
      {
        name: 'Oreo Brownie',
        price: 90,
        description: 'Rich chocolate fudge brownie baked with crunchy crushed Oreo cookies & chocolate drizzle',
        publicId: 'oreo-brownie',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b7/Oreo_brownie_-_Cafe_Coho_2024-05-30.jpg/960px-Oreo_brownie_-_Cafe_Coho_2024-05-30.jpg',
      },
      {
        name: 'Nutella Brownie',
        price: 90,
        description: 'Warm chocolate brownie generously smothered in creamy roasted hazelnut Nutella spread',
        publicId: 'nutella-brownie',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/0/01/Hazelnut_brownie_-_Trading_Post_Coffee_Roasters_2026-06-28.jpg/960px-Hazelnut_brownie_-_Trading_Post_Coffee_Roasters_2026-06-28.jpg',
      },
      {
        name: 'Brownie with Icecream',
        price: 110,
        description: 'Warm sizzling chocolate fudge brownie crowned with a generous scoop of creamy vanilla ice cream',
        publicId: 'brownie-with-icecream',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/4/44/Brownie_with_chocolate_ice-cream.jpg/960px-Brownie_with_chocolate_ice-cream.jpg',
      },
      {
        name: 'Lotus Biscoff Brownie',
        price: 120,
        description: 'Gooey chocolate brownie topped with warm melted Lotus Biscoff cookie butter and speculoos crunch',
        publicId: 'lotus-biscoff-brownie',
        sourceUrl:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/5c/Salted_caramel_brownie_-_The_Roastery_2025-09-15.jpg/960px-Salted_caramel_brownie_-_The_Roastery_2025-09-15.jpg',
      },
    ],
  },
];

async function seedZorroMenu() {
  console.log('--- Seeding Zorro Shopkeeper Menu (OUTLET #6) ---');

  let shop = await prisma.shop.findFirst({
    where: { OR: [{ slug: 'zorro' }, { id: 6 }] },
  });

  if (!shop) {
    console.error('❌ Shop "Zorro" (ID: 6, slug: "zorro") not found!');
    process.exit(1);
  }

  console.log(`Found Shop: "${shop.name}" (ID: ${shop.id}, Slug: ${shop.slug})`);

  // Upload banner image if missing
  let bannerUrl = shop.bannerUrl;
  if (!bannerUrl) {
    try {
      bannerUrl = await fetchAndUploadToCloudinary(BANNER_SOURCE, 'zorro-banner');
      console.log(`Uploaded shop banner: ${bannerUrl}`);
    } catch (err) {
      console.warn('Could not upload banner, using fallback URL:', err);
      bannerUrl = BANNER_SOURCE;
    }
  }

  await prisma.shop.update({
    where: { id: shop.id },
    data: {
      description:
        shop.description ||
        'Artisanal Desserts & Shakes — Signature Tiramisu, Tresleches Milk Cakes, Basque Cheesecakes, Loaded Brownies, Korean Cheese Buns & Thick Shakes.',
      bannerUrl,
    },
  });

  // Check if shop already has order items linked to products before deleting
  const existingProductsCount = await prisma.product.count({
    where: { shopId: shop.id },
  });

  if (existingProductsCount === 0) {
    await prisma.category.deleteMany({
      where: { shopId: shop.id },
    });
  }

  let totalProductsAdded = 0;

  for (const catData of ZORRO_MENU) {
    const existingCat = await prisma.category.findFirst({
      where: {
        shopId: shop.id,
        name: catData.category,
      },
    });
    const category = existingCat
      ? await prisma.category.update({
          where: { id: existingCat.id },
          data: {
            description: catData.description,
            sortOrder: catData.sortOrder,
            isActive: true,
          },
        })
      : await prisma.category.create({
          data: {
            shopId: shop.id,
            name: catData.category,
            description: catData.description,
            sortOrder: catData.sortOrder,
            isActive: true,
          },
        });

    console.log(`Synced Category: "${category.name}" (ID: ${category.id})`);

    for (const item of catData.items) {
      let imageUrl = item.sourceUrl;
      try {
        imageUrl = await fetchAndUploadToCloudinary(item.sourceUrl, item.publicId);
        console.log(`  📸 Uploaded ${item.name} -> ${imageUrl}`);
      } catch (err) {
        console.warn(`  ⚠️ Upload failed for ${item.name}, using source URL:`, err);
      }

      const existingProduct = await prisma.product.findFirst({
        where: { shopId: shop.id, name: item.name },
      });

      if (existingProduct) {
        await prisma.product.update({
          where: { id: existingProduct.id },
          data: {
            categoryId: category.id,
            price: item.price,
            description: item.description,
            imageUrl,
            isAvailable: true,
          },
        });
      } else {
        await prisma.product.create({
          data: {
            shopId: shop.id,
            categoryId: category.id,
            name: item.name,
            price: item.price,
            description: item.description,
            imageUrl,
            isAvailable: true,
          },
        });
      }
      totalProductsAdded++;
    }
  }

  console.log(`\n✅ Zorro Menu Seeding Completed!`);
  console.log(`Total Categories: ${ZORRO_MENU.length}`);
  console.log(`Total Dishes Synced: ${totalProductsAdded}`);
}

seedZorroMenu()
  .catch((err) => {
    console.error('❌ Seeding failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
