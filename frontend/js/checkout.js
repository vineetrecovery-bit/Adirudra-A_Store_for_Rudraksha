// Checkout: validation and order creation via the API. Payment is still to be integrated.
(function () {
  'use strict';
  const { Cart, MyOrders, api, quote, money, esc, $, $$, visual } = Store;

  const MESSAGES = {
    name: 'Please enter your full name.',
    phone: 'Enter a valid 10-digit Indian mobile number.',
    email: 'Enter a valid email address.',
    address: 'Please enter your delivery address.',
    city: 'Please enter your city.',
    state: 'Please select your state.',
    pincode: 'Enter a valid 6-digit PIN code.',
    password: 'Use at least 8 characters, or leave it empty.'
  };

  // In the admin's live preview, show the form even with an empty cart so its text can be edited.
  const isPreview = document.documentElement.classList.contains('is-preview');
  let submitting = false;

  async function renderSummary() {
    let t;
    try { t = await quote(); } catch (err) { $('#sumRows').innerHTML = `<p class="field__error">${esc(err.message)}</p>`; return; }
    if (!t.lines.length) { if (!isPreview) showEmpty(); return; }
    $('#miniItems').innerHTML = t.lines.map((l) => `
      <div class="mini-item">
        <div class="mini-item__thumb">${visual(l.product, true)}<span class="mini-item__qty">${l.qty}</span></div>
        <span>${esc(l.name)}</span>
        <strong>${money(l.total)}</strong>
      </div>`).join('');
    $('#sumRows').innerHTML = `
      ${t.issues.length ? `<p class="field__error" style="margin-bottom:10px">${t.issues.map((i) => esc(`${(Store.byId(i.id) || { name: 'An item' }).name}: ${i.message}`)).join('<br>')} — <a href="cart.html">update cart</a></p>` : ''}
      <div class="summary-row summary-row--total"><span>Total</span><span>${money(t.total)}</span></div>`;
    // ==================== Payment part to be integrated ====================
    // With payment: Store.CONFIG.razorpay ? `Pay ${money(t.total)}` : …
    if (!submitting) $('#placeBtn').textContent = `Place order · ${money(t.total)}`;
  }

  function showEmpty() { $('#checkoutForm').hidden = true; $('#emptyCheckout').hidden = false; }

  function setFieldError(input, message) {
    const field = input.closest('.field'); if (!field) return;
    field.classList.toggle('has-error', Boolean(message));
    input.setAttribute('aria-invalid', String(Boolean(message)));
    $('.field__error', field).textContent = message || '';
  }

  function validateField(input) {
    if (input.name === 'phone') input.value = input.value.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
    if (input.name === 'pincode') input.value = input.value.replace(/\D/g, '');
    const ok = input.value.trim() !== '' ? input.checkValidity() : !input.required;
    setFieldError(input, ok ? '' : (MESSAGES[input.name] || 'This field is required.'));
    return ok;
  }

  function setBusy(busy, label) {
    submitting = busy;
    const btn = $('#placeBtn');
    btn.disabled = busy;
    if (label) btn.textContent = label;
  }

  Store.onReady(() => {
    if (!Cart.items().length && !isPreview) { showEmpty(); return; }
    // Signed in: fill in what the account knows; the password box is only for guests.
    const user = Store.user;
    if (user) {
      for (const k of ['name', 'phone', 'email']) if (!$(`#${k}`).value && user[k]) $(`#${k}`).value = user[k];
      $('#passwordField').remove();
      $('#signInNote').remove();
    }

    $('#state').insertAdjacentHTML('beforeend', Store.CONFIG.states.map((s) => `<option>${esc(s)}</option>`).join(''));
    // ==================== Payment part to be integrated ====================
    // $('#upiDesc').dataset.site = Store.CONFIG.razorpay ? 'pages.checkout.onlineText' : 'pages.checkout.onlineTextNoGateway';
    if (window.Site) Site.apply($('#checkoutForm'));
    renderSummary();

    const form = $('#checkoutForm');
    $$('.field .input, .field .select', form).forEach((el) => {
      el.addEventListener('blur', () => validateField(el));
      ['input', 'change'].forEach((ev) => el.addEventListener(ev, () => { if (el.closest('.field').classList.contains('has-error')) validateField(el); }));
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitting) return;
      const inputs = $$('.field .input[required], .field .select[required]', form);
      const results = inputs.map(validateField);
      if (results.includes(false)) { inputs[results.indexOf(false)].focus(); return; }

      const customer = Object.fromEntries(new FormData(form));
      const password = customer.password || '';
      delete customer.password;
      setBusy(true, 'Placing order…');
      let order;
      try {
        order = await api('/orders', { method: 'POST', body: { items: Cart.items(), customer, password } });
        MyOrders.add(order.id, order.token);
        Cart.clear();
        // ==================== Payment part to be integrated ====================
        // The order is placed; open the payment window here once payment is integrated:
        // if (order.razorpay) {
        //   setBusy(true, 'Waiting for payment…');
        //   await Store.payWithRazorpay({ orderId: order.id, token: order.token, razorpay: order.razorpay, customer });
        // }
        location.href = `order.html?id=${encodeURIComponent(order.id)}&token=${encodeURIComponent(order.token)}`;
      } catch (err) {
        if (order) {
          // Order exists but payment verification failed: show the order page, which explains next steps.
          location.href = `order.html?id=${encodeURIComponent(order.id)}&token=${encodeURIComponent(order.token)}`;
          return;
        }
        setBusy(false);
        renderSummary();
        const fields = err.body && err.body.fields;
        if (fields) {
          Object.entries(fields).forEach(([name, msg]) => { const el = form.elements[name]; if (el) setFieldError(el, msg); });
          const first = Object.keys(fields).map((n) => form.elements[n]).find(Boolean);
          if (first) first.focus();
        }
        Store.toast(err.message, false);
      }
    });
  });
})();
