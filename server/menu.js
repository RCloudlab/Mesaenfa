// Menu base: la carta de Club Hell. Precios en pesos; despues se cambian en Administrar.
// [nombre, icono, color, donde se prepara, comentarios rapidos, productos]

// Lo que se vende en dos tamaños son dos productos: CH (chico) y G (grande).
const dos = (name, icon, ch, g) => [[`${name} CH`, icon, ch], [`${name} G`, icon, g]];

const MENU = [
  ['Coctelería', '🍹', '#ff5d8f', 'barra',
    'Sin hielo, Poco hielo, Cargado, Suave, Poco dulce, Con tequila, Con mezcal, Con mineral, Con cerveza cero, Sin sal, Sin chile, Con popote', [
      ...dos('Mojito de coco', '🍹', 70, 130),
      ...dos('Mojito tradicional', '🍹', 70, 130),
      ...dos('Mojito de fresa', '🍹', 70, 130),
      ...dos('Mojito de mango', '🍹', 70, 130),
      ...dos('Mojito tinto', '🍷', 85, 140),
      ...dos('Pitufo', '🍹', 70, 130),
      ...dos('Paloma', '🍹', 60, 120),
      ['Vodka tonic', '🍸', 80],
      ['Barullo', '🍹', 80],
      ['Paradise', '🍹', 80],
      ['Vampiro', '🍹', 80],
      ['Piña colada', '🍹', 85],
      ['Malibú', '🍹', 80],
      ['Alfonso XIII', '🍸', 85],
      ['Gin tonic', '🍸', 85],
      ['Baileys', '🥃', 100],
      ...dos('Miche infernal', '🔥', 70, 120),
      ...dos('Michelada tradicional', '🍻', 60, 100),
      ...dos('Mentirosa', '🍻', 60, 100),
      ...dos('Preparado p/miche', '🍻', 35, 60),
    ]],
  ['Cubas', '🥃', '#a78bfa', 'barra',
    'Con refresco, Con agua mineral, Con jugo, Con jugo de arándano, Con Sprite, Sin hielo, Poco hielo, Cargado, Suave, Con limón', [
      ['Red Label', '🥃', 80],
      ["Jack Daniel's", '🥃', 80],
      ['Old Parr', '🥃', 130],
      ['Etiqueta Negra', '🥃', 170],
      ['José Cuervo', '🥃', 60],
      ['Centenario Plata', '🥃', 70],
      ['Tradicional Cristalino', '🥃', 140],
      ['1800 Reposado', '🥃', 100],
      ['1800 Cristalino', '🥃', 140],
      ['Don Julio 70', '🥃', 150],
      ['Capitán Morgan', '🥃', 60],
      ['Bacardí Blanco', '🥃', 60],
      ['Torres 5', '🥃', 60],
      ['Torres 10', '🥃', 70],
      ['Absolut Azul', '🥃', 70],
      ['Absolut Raspberry', '🥃', 70],
      ['Zaverich', '🥃', 55],
    ]],
  ['Cerveza', '🍺', '#f5b301', 'barra',
    'Bien fría, Al tiempo, Con vaso, Vaso escarchado, Con limón, Sin sal, Sin chile, Con popote', [
      ['Corona', '🍺', 35],
      ['Victoria', '🍺', 35],
      ['Cero', '🍺', 35],
      ['Cerveza light', '🍺', 35],
      ['Modelo Especial', '🍺', 45],
      ['Michelob Ultra', '🍺', 40],
      ['Negra Especial', '🍺', 45],
      ['Latón Corona Extra', '🍺', 45],
      ['Caguama', '🍺', 60],
      ['Caguama 2x110', '🍻', 110],
    ]],
  ['Comida', '🍗', '#fb923c', 'cocina',
    'Salsa BBQ, Salsa Búfalo, Mitad y mitad, Salsa aparte, De mantequilla, Naturales, Para llevar, Platos extra', [
      ['Alitas', '🍗', 110],
      ['Boneless', '🍗', 110],
      ['Palomitas', '🥜', 35],
      ['Papas a la francesa', '🍟', 35],
      ['Bolsa Sabritas', '🍟', 30],
    ]],
];

// Menu inventado de la primera version, para retirarlo de los bares que ya lo tenian.
const DEMO = {
  Cerveza: 45, Michelada: 70, Chelada: 60, Clamato: 75, Corona: 45, Victoria: 45, 'Pacífico': 45, 'Modelo Especial': 50,
  'Negra Modelo': 50, Tecate: 40, Indio: 40, 'XX Lager': 45, Ultra: 55, Heineken: 55, 'Cubeta 10': 400,
  Tequila: 80, Cuba: 90, Paloma: 90, Margarita: 110, Mojito: 110, 'Piña colada': 110, 'Gin tonic': 130, 'Vodka tonic': 110,
  Whisky: 120, Mezcal: 100, Vampiro: 90, Cantarito: 110, Azulito: 90, Carajillo: 130, 'Perla negra': 130, 'Copa de vino': 100,
  'Shot de tequila': 60, 'Shot de mezcal': 70, 'Jägermeister': 90, Kamikaze: 70, Muppet: 70, Cucaracha: 90,
  'Tequila Jimador': 1100, 'Don Julio 70': 2200, 'Mezcal 400 Conejos': 1400, 'Bacardí': 1000, Absolut: 1200, Smirnoff: 900,
  'Red Label': 1300, "Buchanan's 12": 2000, Ginebra: 1300, 'Vino tinto': 600,
  Refresco: 35, Agua: 25, 'Agua mineral': 35, Limonada: 45, Jugo: 40, Energizante: 70, 'Piñada': 70, 'Café': 35,
  Papas: 60, Alitas: 130, Boneless: 140, Nachos: 100, 'Dedos de queso': 110, Hamburguesa: 130, 'Hot dog': 70, Tacos: 90,
  Pizza: 150, Cacahuates: 40,
  Cover: 100, Cigarros: 90, Hielo: 30, Descorche: 300, 'Billar 1 hora': 80,
};

module.exports = { MENU, DEMO };
