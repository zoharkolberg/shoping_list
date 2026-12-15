import { categories, normalizeName, units } from './catalog.js';

const limit = 6;
const collator = new Intl.Collator('he');
const normalize = (name) => normalizeName(name.replace(/\p{M}/gu, ''));

function matchRank(product, query) {
  if (product.normalizedName === query) return 0;
  if (product.normalizedName.startsWith(query)) return 1;
  if (product.normalizedAliases.some((alias) => alias.startsWith(query))) return 2;
  return [product.normalizedName, ...product.normalizedAliases].some((name) => name.includes(query))
    ? 3 : Infinity;
}

function prepareProducts(entries) {
  return entries
    .filter((product) => Object.hasOwn(units, product.default_unit_id))
    .map((product) => ({
      ...product,
      normalizedName: normalize(product.name),
      normalizedAliases: product.aliases.map(normalize),
    }));
}

export function attachProductPicker(form, submitSuggestion) {
  const input = form.elements.namedItem('name');
  const menu = form.querySelector('#product-suggestions');
  const error = form.querySelector('#catalog-error');
  const vocabularyOption = form.querySelector('#vocabulary-option');
  const saveVocabulary = form.elements.namedItem('save_to_vocabulary');
  const defaults = { category_id: 'other', unit_id: 'piece' };
  const overrides = new Set();
  let catalog = [];
  let vocabulary = [];
  let listCategories = new Map(Object.entries(categories));
  let products = [];
  let options = [];
  let activeIndex = -1;

  function categoryFor(product) {
    return listCategories.has(product?.default_category_id) ? product.default_category_id : 'other';
  }

  function applyDefaults(product) {
    for (const [field, fallback] of Object.entries(defaults)) {
      if (!overrides.has(field)) {
        form.elements.namedItem(field).value = field === 'category_id'
          ? categoryFor(product) : product?.['default_' + field] ?? fallback;
      }
    }
  }

  function closeMenu() {
    options = [];
    activeIndex = -1;
    menu.hidden = true;
    menu.replaceChildren();
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function offerVocabularySave(visible) {
    vocabularyOption.hidden = !visible;
    if (!visible) saveVocabulary.checked = false;
  }

  function selectProduct(product) {
    input.value = product.name;
    applyDefaults(product);
    offerVocabularySave(false);
    closeMenu();
    submitSuggestion();
  }

  function showMenu() {
    const query = normalize(input.value);
    closeMenu();
    if (!query) return;

    const matches = products.map((product) => ({ product, rank: matchRank(product, query) }))
      .filter(({ rank }) => Number.isFinite(rank))
      .sort((a, b) => a.rank - b.rank || collator.compare(a.product.name, b.product.name))
      .slice(0, limit);
    for (const [category, title] of listCategories) {
      const groupMatches = matches.filter(({ product }) => categoryFor(product) === category);
      if (!groupMatches.length) continue;
      const group = document.createElement('div');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', title);
      const heading = document.createElement('p');
      heading.className = 'suggestion-category';
      heading.setAttribute('aria-hidden', 'true');
      heading.textContent = title;
      group.append(heading);
      for (const { product } of groupMatches) {
        const option = document.createElement('button');
        option.type = 'button';
        option.tabIndex = -1;
        option.id = 'product-option-' + options.length;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        option.textContent = product.name;
        let releasedOutside = false;
        option.addEventListener('pointerdown', () => { releasedOutside = false; });
        option.addEventListener('pointerup', (event) => {
          if (event.pointerType !== 'touch' || !event.isPrimary) return;
          // Touch pointers can stay captured by an option after moving off it.
          releasedOutside = !option.contains(document.elementFromPoint(event.clientX, event.clientY));
          if (!releasedOutside) selectProduct(product);
        });
        option.addEventListener('click', (event) => {
          if (menu.contains(option) && (!releasedOutside || event.detail === 0)) selectProduct(product);
        });
        options.push({ option, product });
        group.append(option);
      }
      menu.append(group);
    }
    menu.hidden = !options.length;
    input.setAttribute('aria-expanded', String(!menu.hidden));
  }

  function updateDefaults() {
    const query = normalize(input.value);
    const match = products.find((product) => product.normalizedName === query) ??
      products.find((product) => product.normalizedAliases.includes(query));
    applyDefaults(match);
    offerVocabularySave(Boolean(query && !match));
  }

  function updateProducts() {
    const savedNames = new Set(vocabulary.map((product) => product.normalizedName));
    products = [...vocabulary, ...catalog.filter((product) => !savedNames.has(product.normalizedName))];
    updateDefaults();
  }

  for (const field of Object.keys(defaults)) {
    form.elements.namedItem(field).addEventListener('change', () => overrides.add(field));
  }
  // Keep focus on the combobox without cancelling the touch gesture.
  menu.addEventListener('mousedown', (event) => event.preventDefault());
  // A touch can blur the input before the option receives the completed tap.
  function dismissOutside(event) {
    if (!menu.hidden && !form.contains(event.target)) closeMenu();
  }
  document.addEventListener('pointerdown', dismissOutside);
  document.addEventListener('focusin', dismissOutside);
  form.addEventListener('click', (event) => {
    if (event.target !== input && !menu.contains(event.target)) closeMenu();
  });
  input.addEventListener('input', () => {
    updateDefaults();
    showMenu();
  });
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Tab') {
      closeMenu();
      return;
    }
    if (event.key === 'Escape' && !menu.hidden) {
      event.preventDefault();
      closeMenu();
    } else if (event.key === 'Enter' && activeIndex !== -1) {
      event.preventDefault();
      selectProduct(options[activeIndex].product);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (menu.hidden) showMenu();
      if (menu.hidden) return;
      event.preventDefault();
      options[activeIndex]?.option.setAttribute('aria-selected', 'false');
      if (event.key === 'ArrowDown') {
        activeIndex = (activeIndex + 1) % options.length;
      } else {
        activeIndex = activeIndex <= 0 ? options.length - 1 : activeIndex - 1;
      }
      const { option } = options[activeIndex];
      option.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView({ block: 'nearest' });
    }
  });
  form.addEventListener('reset', () => {
    overrides.clear();
    offerVocabularySave(false);
    closeMenu();
  });

  fetch(new URL('./products.json', import.meta.url))
    .then((response) => {
      if (!response.ok) throw new Error('Product catalog unavailable');
      return response.json();
    })
    .then((entries) => {
      catalog = prepareProducts(entries);
      updateProducts();
      if (document.activeElement === input) showMenu();
    })
    .catch(() => { error.hidden = false; });

  return (entries, activeCategories) => {
    const categoryChanged = activeCategories.size !== listCategories.size ||
      [...activeCategories].some(([id, title]) => listCategories.get(id) !== title);
    vocabulary = prepareProducts(entries);
    listCategories = activeCategories;
    updateProducts();
    if (categoryChanged && !menu.hidden) showMenu();
  };
}
