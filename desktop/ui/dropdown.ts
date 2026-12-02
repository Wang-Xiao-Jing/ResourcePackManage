interface UiDropdownApi {
  enhance(select: HTMLSelectElement): void;
  enhanceAll(root?: ParentNode): void;
  sync(select: HTMLSelectElement): void;
  dispose(select: HTMLSelectElement): void;
  setSuggestions(input: HTMLInputElement, values: string[]): void;
  placePopup(menu: HTMLElement, anchor: HTMLElement): void;
  closeAll(): void;
}

interface Window {
  uiDropdown: UiDropdownApi;
}

(() => {
  const instances = new WeakMap<HTMLSelectElement, {
    sync: () => void;
    dispose: () => void;
  }>();

  let activeClose: (() => void) | null = null;
  let menuSequence = 0;

  function caret() {
    const icon = document.createElement('span');
    icon.className = 'c-select-caret';
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }

  function listbox(owner: HTMLElement, id?: string) {
    const menu = document.createElement('div');
    menu.id = id ?? `ui-listbox-${++menuSequence}`;
    menu.className = 'ui-menu c-select-menu';
    menu.setAttribute('role', 'listbox');
    if (!owner.id) owner.id = `${menu.id}-control`;
    menu.setAttribute('aria-labelledby', owner.id);
    menu.hidden = true;
    owner.setAttribute('aria-controls', menu.id);
    return menu;
  }

  function option(label: string, selected: boolean) {
    const item = document.createElement('button');
    item.type = 'button';
    item.tabIndex = -1;
    item.className = 'c-select-option';
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', String(selected));
    item.textContent = label;
    return item;
  }

  function placePopup(menu: HTMLElement, anchor: HTMLElement) {
    const host = anchor.closest('dialog') ?? document.body;
    if (menu.parentElement !== host) host.append(menu);
    const rect = anchor.getBoundingClientRect();
    const margin = 8, gap = 4;
    const available = Math.max(1, innerWidth - 2 * margin);
    const width = Math.min(available, Math.max(132, rect.width));
    const below = innerHeight - rect.bottom - margin - gap, above = rect.top - margin - gap;
    menu.style.position = 'fixed';
    menu.style.minWidth = `${width}px`;
    menu.style.maxWidth = `${Math.min(available, Math.max(width, 360))}px`;
    menu.style.maxHeight = '';
    menu.hidden = false;
    const upward = Math.min(280, menu.offsetHeight) > below && above > below;
    menu.style.maxHeight = `${Math.max(0, Math.min(280, upward ? above : below))}px`;
    menu.style.top = upward ? 'auto' : `${Math.round(rect.bottom + gap)}px`;
    menu.style.bottom = upward ? `${Math.round(innerHeight - rect.top + gap)}px` : 'auto';
    const left = Math.max(margin, Math.min(rect.left, innerWidth - menu.offsetWidth - margin));
    menu.style.left = `${Math.round(left)}px`;
  }

  function closeAll() {
    if (activeClose) {
      const fn = activeClose;
      activeClose = null;
      fn();
    }
  }

  function enhance(select: HTMLSelectElement) {
    if (instances.has(select)) {
      instances.get(select)!.sync();
      return;
    }

    const previousTabIndex=select.getAttribute('tabindex'),previousAriaHidden=select.getAttribute('aria-hidden');
    select.classList.add('native-select-hidden');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden','true');

    const wrap = document.createElement('div');
    wrap.className = 'c-select';
    if (select.id) wrap.dataset.for = select.id;

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'c-select-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');

    const label = document.createElement('span');
    label.className = 'c-select-label';

    trigger.append(label, caret());
    const menu = listbox(trigger);

    select.parentNode?.insertBefore(wrap, select);
    wrap.append(select, trigger);

    let openState = false;

    function close() {
      if (!openState) return;
      openState = false;
      menu.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      if (activeClose === close) activeClose = null;
    }

    function open() {
      if (select.disabled) return;
      if (openState) {
        close();
        return;
      }
      closeAll();
      sync();
      placePopup(menu, trigger);
      openState = true;
      trigger.setAttribute('aria-expanded', 'true');
      activeClose = close;
      const selected = menu.querySelector<HTMLButtonElement>('[aria-selected="true"]');
      if (selected) selected.scrollIntoView({ block: 'nearest' });
    }

    function sync() {
      const options = Array.from(select.options);
      const current = options.find((opt) => opt.value === select.value) || options[0];
      label.textContent = current ? current.textContent || '' : '';
      const name=select.getAttribute('aria-label')||select.labels?.[0]?.querySelector('span')?.textContent;
      if(name)trigger.setAttribute('aria-label',`${name} · ${label.textContent}`);
      trigger.disabled = select.disabled;
      wrap.classList.toggle('is-disabled', select.disabled);

      menu.replaceChildren(
        ...options.map((opt) => {
          const item = option(opt.textContent || '', opt.value === select.value);
          item.dataset.value = opt.value;
          item.disabled = opt.disabled;
          item.onclick = (event) => {
            event.stopPropagation();
            if (opt.disabled) return;
            const changed = select.value !== opt.value;
            select.value = opt.value;
            sync();
            close();
            if (changed) {
              select.dispatchEvent(new Event('change', { bubbles: true }));
            }
            trigger.focus();
          };
          return item;
        })
      );
    }

    trigger.onclick = (event) => {
      event.stopPropagation();
      open();
    };
    function closeWhenLeaving(event: FocusEvent) {
      const next = event.relatedTarget;
      if (next instanceof Node && (next === trigger || menu.contains(next))) return;
      close();
    }
    trigger.addEventListener('focusout', closeWhenLeaving);
    menu.addEventListener('focusout', closeWhenLeaving);

    trigger.onkeydown = (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        const arrow = event.key === 'ArrowDown' || event.key === 'ArrowUp';
        if (!openState || !arrow) open();
        if (!openState) return;
        const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('.c-select-option:not(:disabled)'));
        const selected = items.find(item => item.getAttribute('aria-selected') === 'true');
        (selected ?? (event.key === 'ArrowUp' ? items.at(-1) : items[0]))?.focus();
      } else if (event.key === 'Escape' && openState) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };

    menu.onkeydown = (event) => {
      const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('.c-select-option:not(:disabled)'));
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        items[(idx + 1) % items.length]?.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        items[(idx - 1 + items.length) % items.length]?.focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        trigger.focus({preventScroll:true});
        close();
      } else if (event.key === 'Tab') {
        trigger.focus({preventScroll:true});
        close();
      }
    };

    select.addEventListener('change', sync);

    const observer = new MutationObserver(() => sync());
    observer.observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });

    instances.set(select, {sync,dispose(){
      close();menu.remove();observer.disconnect();select.removeEventListener('change',sync);
      wrap.replaceWith(select);select.classList.remove('native-select-hidden');
      if(previousTabIndex===null)select.removeAttribute('tabindex');else select.setAttribute('tabindex',previousTabIndex);
      if(previousAriaHidden===null)select.removeAttribute('aria-hidden');else select.setAttribute('aria-hidden',previousAriaHidden);
      instances.delete(select);
    }});
    sync();
  }

  function enhanceAll(root: ParentNode = document) {
    for (const select of Array.from(root.querySelectorAll<HTMLSelectElement>('select'))) {
      enhance(select);
    }
  }

  function sync(select: HTMLSelectElement) {
    instances.get(select)?.sync();
  }

  const editableInstances = new WeakMap<HTMLInputElement, (values: string[]) => void>();
  function setSuggestions(input: HTMLInputElement, values: string[]) {
    const instance = editableInstances.get(input);
    if (instance) {
      instance(values);
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'c-select c-combo';
    input.before(wrap);
    wrap.append(input);
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    const trigger = document.createElement('button');
    trigger.className = 'c-combo-trigger';
    trigger.type = 'button';
    trigger.tabIndex = -1;
    trigger.setAttribute('aria-hidden', 'true');
    trigger.append(caret());
    wrap.append(trigger);
    const menu = listbox(input,input.id?`${input.id}-suggestions`:undefined);
    menu.classList.add('c-combo-menu');

    let choices = values, matches: string[] = [], active = -1, committed = input.value;
    let committing = false;
    function close() {
      menu.hidden = true;
      active = -1;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      if (activeClose === close) activeClose = null;
    }
    function select(value: string) {
      input.value = value;
      close();
      if (value === committed) return;
      committing = true;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      committing = false;
      committed = input.value;
    }
    function show(query: string) {
      if (input.disabled) return;
      matches = choices.filter(value => value.toLowerCase().includes(query.toLowerCase()));
      if (!matches.length) {
        close();
        return;
      }
      if (activeClose !== close) closeAll();
      menu.replaceChildren(...matches.map((value, index) => {
        const item = option(value, false);
        item.id = `${menu.id}-${index}`;
        item.onpointerdown = event => event.preventDefault();
        item.onclick = () => select(value);
        return item;
      }));
      placePopup(menu, wrap);
      menu.scrollTop = 0;
      active = -1;
      input.setAttribute('aria-expanded', 'true');
      input.removeAttribute('aria-activedescendant');
      activeClose = close;
    }
    input.addEventListener('focus', () => { committed = input.value; });
    input.addEventListener('input', () => show(input.value));
    input.addEventListener('change', event => {
      if (!committing && input.value === committed) event.stopImmediatePropagation();
      committed = input.value;
      close();
    }, true);
    input.addEventListener('blur', close);
    input.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (menu.hidden) show(input.value === committed ? '' : input.value);
        if (menu.hidden) return;
        if (active >= 0) menu.children[active].setAttribute('aria-selected', 'false');
        const forward = event.key === 'ArrowDown';
        active = active < 0 ? (forward ? 0 : matches.length - 1) : (active + (forward ? 1 : matches.length - 1)) % matches.length;
        const item = menu.children[active] as HTMLElement;
        item.setAttribute('aria-selected', 'true');
        input.setAttribute('aria-activedescendant', item.id);
        if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop;
        else if (item.offsetTop + item.offsetHeight > menu.scrollTop + menu.clientHeight) {
          menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight;
        }
      } else if (event.key === 'Enter') {
        event.preventDefault();
        select(menu.hidden || active < 0 ? input.value : matches[active]);
      } else if (event.key === 'Escape' && !menu.hidden) {
        event.preventDefault();
        event.stopPropagation();
        input.value = committed;
        close();
      }
    });
    trigger.onpointerdown = event => event.preventDefault();
    trigger.onclick = () => {
      if (input.disabled) return;
      if (!menu.hidden) {
        close();
        return;
      }
      input.focus();
      show('');
    };
    editableInstances.set(input, next => {
      const changed = next.length !== choices.length || next.some((value, index) => value !== choices[index]);
      choices = next;
      trigger.disabled = input.disabled;
      if (!menu.hidden && (changed || input.disabled)) close();
    });
    trigger.disabled = input.disabled;
  }

  window.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    if (!target?.closest('.c-select') && !target?.closest('.c-select-menu')) {
      closeAll();
    }
  });
  window.addEventListener('resize', closeAll);
  window.addEventListener('scroll', (event) => {
    const target = event.target as HTMLElement | null;
    if (!target?.classList?.contains('c-select-menu')) {
      closeAll();
    }
  }, true);

  window.uiDropdown = { enhance, enhanceAll, sync, dispose:select=>instances.get(select)?.dispose(), setSuggestions, placePopup, closeAll };
})();
