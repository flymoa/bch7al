import { Image, View } from 'react-native';
import { productCategory } from '@/product-category';
import { currentScheme, sheet, useTheme } from '@/theme';
import { radius, referencePalette, size } from '@/tokens';

const thumbnails = {
  herbs: require('../../assets/product-thumbnails/herbs.png'),
  onion: require('../../assets/product-thumbnails/onion.png'),
  potato: require('../../assets/product-thumbnails/potato.png'),
  water: require('../../assets/product-thumbnails/water.png'),
  butter: require('../../assets/product-thumbnails/butter.png'),
  chocolate: require('../../assets/product-thumbnails/chocolate.png'),
  cola: require('../../assets/product-thumbnails/cola.png'),
  toothpaste: require('../../assets/product-thumbnails/toothpaste.png'),
  milk: require('../../assets/product-thumbnails/milk.png'),
  egg: require('../../assets/product-thumbnails/egg.png'),
  bread: require('../../assets/product-thumbnails/bread.png'),
  grains: require('../../assets/product-thumbnails/grains.png'),
  oil: require('../../assets/product-thumbnails/oil.png'),
  tea: require('../../assets/product-thumbnails/tea.png'),
  meat: require('../../assets/product-thumbnails/meat.png'),
  fish: require('../../assets/product-thumbnails/fish.png'),
  veg: require('../../assets/product-thumbnails/veg.png'),
  fruit: require('../../assets/product-thumbnails/fruit.png'),
  cleaning: require('../../assets/product-thumbnails/cleaning.png'),
  pack: require('../../assets/product-thumbnails/pack.png'),
};

export function ProductThumbnail({ name }: { name: string }) {
  useTheme();
  return (
    <View style={st.tile} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Image source={thumbnails[productCategory(name)]} style={st.image} resizeMode="contain" accessible={false} />
    </View>
  );
}

const st = sheet(() => ({
  tile: { width: size.lead, height: size.lead, borderRadius: radius.md, backgroundColor: referencePalette[currentScheme()].productTile },
  image: { width: '100%', height: '100%' },
}));
