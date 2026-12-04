import { caught, formValues, type Account, type Attributes, type FeatureContext, type Overview, type Profile } from "./contracts.js";

export function createFeatures({
  api,
  element,
  notify,
  getSession,
  setSession,
  renderNavigation,
  profileCard
}: FeatureContext) {
  const el = element;
  const root = document.getElementById("app")!;

  let sequence = 0;

  const labels: Record<string,string> = {
    pending: "Aguardando revisão",
    approved: "Aprovado",
    rejected: "Rejeitado",
    active: "Ativa",
    canceled: "Cancelada",
    incomplete: "Pagamento incompleto",
    incomplete_expired: "Checkout expirado",
    past_due: "Pagamento pendente",
    unpaid: "Pagamento não realizado",
    trialing: "Período de teste",
    paused: "Pausada",
    none: "Sem assinatura",
    spam: "Spam",
    harassment: "Assédio",
    fraud: "Fraude",
    copyright: "Direitos autorais",
    other: "Outro"
  };

  function label(value: string) {
    return labels[value] || value || "Não informado";
  }

  function date(value: string) {
    const parsed = new Date(value);

    return Number.isNaN(parsed.getTime())
      ? "Não informado"
      : parsed.toLocaleString("pt-BR");
  }

  function inputField(title: string, name: string, type = "text", attributes: Attributes = {}) {
    const control = el("input", {
      name,
      type,
      ...attributes
    });

    return {
      control,
      view: el("label", { class: "field" }, title, control)
    };
  }

  function passwordField(title: string, name: string, autocomplete = "current-password") {
    return inputField(title, name, "password", {
      required: true,
      minlength: 12,
      maxlength: 128,
      autocomplete
    });
  }

  function areaField(title: string, name: string, maxLength: number, required = false) {
    const control = el("textarea", {
      name,
      maxlength: maxLength,
      rows: 4,
      required
    });

    return {
      control,
      view: el("label", { class: "field" }, title, control)
    };
  }

  function selectField(title: string, name: string, choices: [string,string][]) {
    const control = el(
      "select",
      { name },
      choices.map(([value, text]) =>
        el("option", { value }, text)
      )
    );

    return {
      control,
      view: el("label", { class: "field" }, title, control)
    };
  }

  function setDisabled(button: HTMLButtonElement, disabled: boolean) {
    button.dataset.disabled = String(disabled);
    button.disabled = disabled;
  }

  function displayActionError(button: HTMLButtonElement, error: Error) {
    const dialog = button.closest("dialog");
    const target = dialog?.querySelector<HTMLElement>("[data-dialog-error]");

    if (target) {
      target.hidden = false;
      target.textContent = error.message;
      target.focus();
    } else {
      notify(error.message, true);
    }
  }

  function action(text: string, task: () => void | Promise<void>, className = "") {
    const button = el(
      "button",
      { type: "button", class: className },
      text
    );

    button.addEventListener("click", async () => {
      if (button.disabled) return;

      button.disabled = true;

      const dialogError = button
        .closest("dialog")
        ?.querySelector<HTMLElement>("[data-dialog-error]");

      if (dialogError) {
        dialogError.hidden = true;
        dialogError.textContent = "";
      }

      try {
        await task();
      } catch (cause) {
        const error = caught(cause);
        displayActionError(button, error);
      } finally {
        button.disabled = button.dataset.disabled === "true";
      }
    });

    return button;
  }

  function createForm(buttonText: string, fields: HTMLElement[], task: (values: Record<string,string>, form: HTMLFormElement) => Promise<void>) {
    const form = el("form", { class: "feature-form" });
    const fieldset = el("fieldset");

    const errorBox = el("p", {
      class: "feature-error",
      role: "alert",
      tabindex: "-1",
      hidden: true
    });

    const submit = el(
      "button",
      {
        type: "submit",
        class: "primary full form-submit"
      },
      buttonText
    );

    fieldset.append(...fields, submit);
    form.append(fieldset, errorBox);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();

      if (!form.reportValidity()) return;

      const values = formValues(form);

      errorBox.hidden = true;
      errorBox.textContent = "";
      fieldset.disabled = true;
      form.setAttribute("aria-busy", "true");

      try {
        await task(values, form);
      } catch (cause) {
        const error = caught(cause);
        errorBox.textContent = error.message;
        errorBox.hidden = false;
        errorBox.focus();
      } finally {
        fieldset.disabled = false;
        form.setAttribute("aria-busy", "false");
      }
    });

    return form;
  }

  function panel(title: string, description = "") {
    const section = el(
      "section",
      { class: "panel feature-stack" },
      el("h2", {}, title)
    );

    if (description) {
      section.append(el("p", { class: "hint" }, description));
    }

    return section;
  }

  function screen(title: string, description: string) {
    document.title = `${title} / chapa`;

    const content = el(
      "div",
      { class: "feature-page feature-stack" },
      el(
        "header",
        { class: "feature-heading" },
        el("p", { class: "eyebrow" }, "Chapa"),
        el("h1", {}, title),
        el("p", { class: "muted" }, description)
      )
    );

    root.replaceChildren(content);
    return content;
  }

  function resetClientSession() {
    setSession({ user: null, csrf: null });
    renderNavigation();
  }

  function completed(title: string, message: string) {
    resetClientSession();

    const content = screen(title, message);

    content.append(
      el(
        "a",
        { class: "button primary", href: "/entrar" },
        "Ir para o login"
      )
    );
  }

  function needLogin() {
    if (getSession().user) return false;

    location.replace("/entrar");
    return true;
  }

  function stateMessage(account: Account) {
    const messages = [];

    if (!account.email && !account.legacyPublished) {
      messages.push(
        "Você pode editar o rascunho. Confirme seu e-mail para publicar o perfil."
      );
    }

    if (account.blocked) {
      messages.push("A publicação da conta está suspensa.");
    } else if (account.review === "pending") {
      messages.push("Seu perfil está privado enquanto aguarda revisão.");
    } else if (account.review === "rejected") {
      messages.push("O perfil foi rejeitado. Ajuste o conteúdo e salve novamente.");
    } else {
      messages.push("Seu perfil foi aprovado.");
    }

    if (account.reviewReason) {
      messages.push(`Motivo informado: ${account.reviewReason}`);
    }

    return messages.join(" ");
  }

  function audioPlayer(url: string, title: string) {
    const parsed = new URL(url, location.origin);

    if (
      parsed.origin !== location.origin ||
      !parsed.pathname.startsWith("/music/")
    ) {
      throw new Error("Endereço de áudio inválido.");
    }

    const audio = el(
      "audio",
      {
        controls: true,
        loop: true,
        preload: "none",
        src: parsed.href,
        "aria-label": title
      },
      "Seu navegador não oferece suporte a áudio."
    );

    audio.addEventListener("play", () => {
      document.querySelectorAll("audio").forEach((other) => {
        if (other !== audio) other.pause();
      });
    });

    return el(
      "section",
      { class: "feature-audio" },
      el("strong", {}, title),
      audio
    );
  }

  function modal(title: string, wide = false) {
    const headingID = `feature-modal-${++sequence}`;

    const dialog = el("dialog", {
      class: `panel feature-dialog${wide ? " feature-dialog-wide" : ""}`,
      "aria-labelledby": headingID
    });

    const content = el("div", {
      class: "feature-stack"
    });

    const close = el(
      "button",
      {
        type: "button",
        class: "ghost",
        "aria-label": "Fechar janela"
      },
      "Fechar"
    );

    close.addEventListener("click", () => dialog.close());

    dialog.append(
      el(
        "header",
        { class: "feature-dialog-heading" },
        el("h2", { id: headingID }, title),
        close
      ),
      el("p", {
        class: "feature-error",
        "data-dialog-error": "",
        role: "alert",
        tabindex: "-1",
        hidden: true
      }),
      content
    );

    dialog.addEventListener("close", () => {
      dialog.querySelectorAll("audio").forEach((audio) => audio.pause());
      dialog.remove();
    }, { once: true });

    document.body.append(dialog);

    return {
      dialog,
      content,
      open: () => dialog.showModal()
    };
  }

  async function init() {
    if (!getSession().user) return;

    let account;

    try {
      account = await api("/api/account");
    } catch (cause) {
        const error = caught(cause);
      if (error.status === 401) {
        resetClientSession();
        return;
      }

      throw error;
    }

    const navigation = document.getElementById("navigation")!;
    const logout = navigation.querySelector("button");

    navigation
      .querySelectorAll("[data-feature-navigation]")
      .forEach((item) => item.remove());

    navigation.insertBefore(
      el(
        "a",
        {
          href: "/conta/configuracoes",
          class: "button ghost",
          "data-feature-navigation": ""
        },
        "Configurações"
      ),
      logout
    );

    if (account.role === "admin") {
      navigation.insertBefore(
        el(
          "a",
          {
            href: "/admin",
            class: "button ghost",
            "data-feature-navigation": ""
          },
          "Admin"
        ),
        logout
      );
    }
  }

  function decorateAuth(register: boolean) {
    const container = document.querySelector(".auth-panel");
    if (!container) return;

    if (register) {
      container.append(
        el(
          "p",
          { class: "hint" },
          "Depois do cadastro, vincule e confirme seu e-mail nas configurações. ",
          "Ele será usado para recuperar sua conta."
        )
      );
    } else {
      container.append(
        el(
          "p",
          { class: "auth-switch" },
          el(
            "a",
            { href: "/conta/recuperar" },
            "Esqueci minha senha"
          )
        )
      );
    }
  }

  async function dashboard() {
    const heading = document.querySelector(".editor-heading");
    if (!heading) return;

    const account = await api("/api/account");

    document.getElementById("account-state")?.remove();

    heading.append(
      el(
        "div",
        { id: "account-state", class: "feature-callout" },
        el("p", {}, stateMessage(account)),
        el(
          "a",
          {
            class: "button",
            href: "/conta/configuracoes"
          },
          "Configurações e assinatura"
        )
      )
    );

    const publicLink = document.querySelector<HTMLAnchorElement>("#view-profile");

    if (publicLink) {
      const published =
        (Boolean(account.email) || account.legacyPublished) &&
        account.review === "approved" &&
        !account.blocked;

      if (published) {
        publicLink.href = `/${account.username}`;
        publicLink.removeAttribute("aria-disabled");
        publicLink.textContent = "Ver perfil público ↗";
      } else {
        publicLink.removeAttribute("href");
        publicLink.setAttribute("aria-disabled", "true");
        publicLink.textContent = "Perfil ainda não publicado";
      }
    }
  }

  function reportDialog(profile: Profile) {
    const window = modal(`Denunciar @${profile.username}`);

    const category = selectField("Categoria", "category", [
      ["spam", "Spam"],
      ["harassment", "Assédio"],
      ["fraud", "Fraude"],
      ["copyright", "Direitos autorais"],
      ["other", "Outro"]
    ]);

    const reason = areaField(
      "Descreva o problema",
      "reason",
      1000,
      true
    );

    reason.control.minLength = 10;

    window.content.append(
      el(
        "p",
        { class: "hint" },
        "Explique o que precisa ser analisado. Não envie senhas ou dados de cartão."
      ),
      createForm(
        "Enviar denúncia",
        [category.view, reason.view],
        async (values) => {
          const result = await api("/api/reports", {
            method: "POST",
            body: {
              username: profile.username,
              category: values.category,
              reason: values.reason
            }
          });

          window.dialog.close();
          notify(result.message);
        }
      )
    );

    window.open();
  }

  function decorateProfile(card: HTMLElement, profile: Profile, preview: boolean) {
    const body = card.querySelector(".profile-body");
    if (!body) return;

    if (profile.premium) {
      const badge = el(
        "span",
        { class: "feature-premium" },
        "✦ Premium"
      );

      body.querySelector(".profile-handle")?.after(badge);
    }

    const credit = body.querySelector(".profile-credit");

    if (profile.musicUrl) {
      body.insertBefore(
        audioPlayer(
          profile.musicUrl,
          profile.musicTitle || "Música do perfil"
        ),
        credit
      );
    }

    if (preview) return;

    const control = getSession().user
      ? action("Denunciar perfil", async () => reportDialog(profile))
      : el(
          "a",
          {
            href: "/entrar",
            class: "button ghost"
          },
          "Entrar para denunciar"
        );

    control.classList.add("feature-report-button");
    body.append(control);
  }

  async function settings() {
    let account = await api("/api/account");

    const params = new URLSearchParams(location.search);
    let billingMessage = "";

    if (params.get("checkout") === "retorno" && account.billingEnabled) {
      try {
        account = await api("/api/billing/refresh", {
          method: "POST"
        });

        billingMessage = account.premium
          ? "A assinatura foi confirmada pelo servidor."
          : "O Premium ainda não foi confirmado. Atualize o estado da cobrança em instantes.";
      } catch (cause) {
        const error = caught(cause);
        billingMessage = error.message;
      }

      history.replaceState(null, "", location.pathname);
    }

    const content = screen(
      "Configurações da conta",
      `Gerencie o e-mail, a assinatura e os arquivos de @${account.username}.`
    );

    content.append(
      el(
        "div",
        { class: "feature-callout" },
        el("p", {}, stateMessage(account)),
        el(
          "a",
          { href: "/painel", class: "button" },
          "Editar meu perfil"
        )
      )
    );

    const emailPanel = panel(
      "E-mail e recuperação",
      "A confirmação exige que você esteja conectado à mesma conta que solicitou o vínculo."
    );

    emailPanel.append(
      el(
        "p",
        { class: "hint" },
        account.email
          ? `E-mail confirmado: ${account.email}`
          : "Nenhum e-mail confirmado."
      )
    );

    if (account.pendingEmail) {
      emailPanel.append(
        el(
          "p",
          { class: "hint" },
          `Aguardando confirmação: ${account.pendingEmail}`
        )
      );
    }

    const email = inputField(
      "E-mail",
      "email",
      "email",
      {
        required: true,
        maxlength: 254,
        autocomplete: "email"
      }
    );

    email.control.value = account.pendingEmail || account.email || "";

    const emailPassword = passwordField(
      "Confirme sua senha atual",
      "password"
    );

    emailPanel.append(
      createForm(
        "Enviar confirmação",
        [email.view, emailPassword.view],
        async (values) => {
          const result = await api("/api/account/email", {
            method: "POST",
            body: values
          });

          emailPassword.control.value = "";
          notify(result.message);
        }
      )
    );

    content.append(emailPanel);

    const billing = panel(
      "Assinatura Premium",
      "O Premium libera upload de música e um selo visual. O preço e a periodicidade aparecem no checkout antes da confirmação."
    );

    billing.append(
      el(
        "p",
        {},
        `Estado: ${label(account.subscriptionState)}. `,
        account.premium ? "Premium habilitado." : "Premium não habilitado."
      )
    );

    if (account.premium && account.premiumUntil) {
      billing.append(
        el(
          "p",
          { class: "hint" },
          `Acesso pago registrado até ${date(account.premiumUntil)}.`
        )
      );
    }

    if (account.blocked) {
      billing.append(
        el(
          "p",
          { class: "feature-error" },
          "A suspensão de publicação não cancela sua assinatura. ",
          "Use o portal de cobrança para gerenciá-la ou cancelá-la."
        )
      );
    }

    if (!account.billingEnabled) {
      billing.append(
        el(
          "p",
          { class: "hint" },
          "Os pagamentos ainda não foram configurados pelo administrador."
        )
      );
    } else {
      const controls = el("div", { class: "actions" });

      const noExistingSubscription = [
        "none",
        "canceled",
        "incomplete_expired"
      ].includes(account.subscriptionState);

      if (noExistingSubscription) {
        const subscribe = action(
          "Assinar Premium",
          async () => {
            const result = await api("/api/billing/checkout", {
              method: "POST"
            });

            location.assign(result.url);
          },
          "primary"
        );

        setDisabled(
          subscribe,
          !account.email ||
          account.blocked ||
          account.review !== "approved"
        );

        controls.append(subscribe);
      }

      if (account.hasCustomer) {
        controls.append(
          action("Gerenciar cobrança", async () => {
            const result = await api("/api/billing/portal", {
              method: "POST"
            });

            location.assign(result.url);
          })
        );
      }

      controls.append(
        action("Atualizar estado", async () => {
          await api("/api/billing/refresh", {
            method: "POST"
          });

          await settings();
          notify("Estado da assinatura atualizado.");
        })
      );

      billing.append(controls);

      if (
        !account.email ||
        account.blocked ||
        account.review !== "approved"
      ) {
        billing.append(
          el(
            "p",
            { class: "hint" },
            "Uma nova assinatura exige e-mail confirmado, perfil aprovado e publicação não suspensa."
          )
        );
      }
    }

    content.append(billing);

    const musicPanel = panel(
      "Música do perfil",
      "Envie um MP3 de até 12 MB. O servidor converte o áudio e usa, no máximo, os primeiros três minutos. A publicação depende de revisão."
    );

    if (account.music) {
      musicPanel.append(
        el(
          "p",
          {},
          `${account.music.title} — ${label(account.music.state)}`
        )
      );

      if (account.music.reason) {
        musicPanel.append(
          el("p", { class: "hint" }, account.music.reason)
        );
      }

      if (account.music.url) {
        musicPanel.append(
          audioPlayer(account.music.url, account.music.title)
        );
      }

      musicPanel.append(
        action("Remover música", async () => {
          if (!window.confirm("Remover a música atual?")) return;

          await api("/api/account/music", {
            method: "DELETE"
          });

          await settings();
          notify("Música removida.");
        }, "danger")
      );
    }

    if (account.premium && !account.blocked && account.email) {
      const title = inputField("Título", "title", "text", {
        required: true,
        maxlength: 80,
        value: "Minha música"
      });

      const file = inputField("Arquivo MP3", "audio", "file", {
        required: true,
        accept: ".mp3,audio/mpeg,audio/mp3"
      });

      const rights = el("input", {
        type: "checkbox",
        name: "rights",
        required: true
      });

      musicPanel.append(
        createForm(
          account.music ? "Enviar nova música" : "Enviar música",
          [
            title.view,
            file.view,
            el(
              "label",
              { class: "feature-check" },
              rights,
              "Tenho autorização para publicar este áudio."
            )
          ],
          async (values) => {
            const selected = file.control.files?.[0];

            if (!selected) {
              throw new Error("Escolha um arquivo MP3.");
            }

            if (selected.size > 12 * 1024 * 1024) {
              throw new Error("O arquivo deve ter no máximo 12 MB.");
            }

            if (
              selected.type &&
              !["audio/mpeg", "audio/mp3", "application/octet-stream"]
                .includes(selected.type)
            ) {
              throw new Error("Escolha um arquivo no formato MP3.");
            }

            const query = new URLSearchParams({
              title: values.title,
              rights: rights.checked ? "1" : "0"
            });

            const result = await api(`/api/account/music?${query}`, {
              method: "PUT",
              raw: true,
              body: selected
            });

            await settings();
            notify(result.message);
          }
        )
      );
    } else {
      musicPanel.append(
        el(
          "p",
          { class: "hint" },
          "Novos uploads exigem Premium ativo, e-mail confirmado e publicação não suspensa."
        )
      );
    }

    content.append(musicPanel);

    const deletion = panel(
      "Excluir minha conta",
      "A solicitação retira o perfil do ar e encerra suas sessões. A fila do servidor encerra a cobrança antes de remover os dados ativos locais."
    );

    deletion.classList.add("feature-danger-panel");

    deletion.append(
      el(
        "p",
        { class: "hint" },
        "A exclusão não solicita reembolso automaticamente. ",
        "Histórico financeiro mantido pelo provedor e cópias de segurança não são apagados por este formulário."
      )
    );

    if (account.role === "admin") {
      deletion.append(
        el(
          "p",
          { class: "hint" },
          "Contas administrativas precisam perder esse papel pelo terminal antes da exclusão."
        )
      );
    } else {
      const password = passwordField("Senha atual", "password");

      const confirmation = inputField(
        "Digite EXCLUIR",
        "confirmation",
        "text",
        {
          required: true,
          pattern: "EXCLUIR",
          autocomplete: "off"
        }
      );

      deletion.append(
        createForm(
          "Solicitar exclusão definitiva",
          [password.view, confirmation.view],
          async (values) => {
            if (!window.confirm(
              "Confirmar a exclusão definitiva da conta e de seus arquivos?"
            )) {
              return;
            }

            const result = await api("/api/account", {
              method: "DELETE",
              body: values
            });

            completed(
              "Exclusão solicitada",
              `${result.message} Se o provedor de cobrança estiver indisponível, a tarefa permanecerá na fila para nova tentativa.`
            );
          }
        )
      );
    }

    content.append(deletion);

    if (billingMessage) notify(billingMessage);
  }

  function recover() {
    const content = screen(
      "Recuperar senha",
      "Informe o e-mail que você confirmou nas configurações da conta."
    );

    const email = inputField("E-mail", "email", "email", {
      required: true,
      maxlength: 254,
      autocomplete: "email"
    });

    const container = panel("Receber instruções");

    container.append(
      createForm(
        "Enviar instruções",
        [email.view],
        async (values, form) => {
          const result = await api("/api/auth/forgot", {
            method: "POST",
            body: values
          });

          form.reset();
          notify(result.message);
        }
      ),
      el(
        "a",
        { href: "/entrar", class: "button ghost" },
        "Voltar para o login"
      )
    );

    content.append(container);
  }

  function tokenPage(kind: "verify"|"reset") {
    const raw = new URLSearchParams(
      location.hash.slice(1)
    ).get("token") || "";

    // Mantém o token somente na memória desta página.
    history.replaceState(null, "", location.pathname);

    const verifying = kind === "verify";

    const content = screen(
      verifying ? "Confirmar e-mail" : "Redefinir senha",
      verifying
        ? "Confirme somente se você solicitou esse vínculo."
        : "Escolha uma nova senha. As sessões anteriores serão encerradas."
    );

    if (!/^[a-f0-9]{64}$/.test(raw)) {
      content.append(
        el(
          "p",
          { class: "feature-error" },
          "O link está incompleto. Abra novamente o endereço recebido por e-mail."
        )
      );

      return;
    }

    if (verifying && !getSession().user) {
      content.append(
        el(
          "p",
          { class: "hint" },
          "Entre na conta que solicitou a confirmação e abra novamente o link do e-mail."
        ),
        el(
          "a",
          { class: "button primary", href: "/entrar" },
          "Entrar"
        )
      );

      return;
    }

    const container = panel(
      verifying ? "Confirmar vínculo" : "Nova senha"
    );

    if (verifying) {
      container.append(
        createForm("Confirmar meu e-mail", [], async () => {
          const result = await api("/api/email/verify", {
            method: "POST",
            body: { token: raw }
          });

          const success = screen("E-mail confirmado", result.message);
          success.append(el("a", { class: "button primary", href: "/painel" }, "Abrir meu painel"));
        })
      );
    } else {
      const password = passwordField(
        "Nova senha",
        "password",
        "new-password"
      );

      const confirmation = passwordField(
        "Repita a nova senha",
        "confirmation",
        "new-password"
      );

      container.append(
        createForm(
          "Redefinir senha",
          [password.view, confirmation.view],
          async (values) => {
            if (values.password !== values.confirmation) {
              throw new Error("As senhas não coincidem.");
            }

            const result = await api("/api/auth/reset", {
              method: "POST",
              body: {
                token: raw,
                password: values.password
              }
            });

            completed("Senha redefinida", result.message);
          }
        )
      );
    }

    content.append(container);
  }

  async function admin() {
    const initial = await api("/api/admin/overview");

    const content = screen(
      "Administração",
      "Revise perfis, músicas e denúncias. Ações de alteração exigem confirmação recente de senha."
    );

    const overview = panel("Visão geral");
    const metrics = el("div", { class: "feature-metrics" });
    const queues = el("div", { class: "feature-stack" });

    overview.append(metrics, queues);

    const security = panel(
      "Autorizar ações",
      "A confirmação de senha libera as ações administrativas por cinco minutos. A autorização é validada pelo servidor."
    );

    const password = passwordField("Sua senha", "password");

    security.append(
      createForm(
        "Confirmar senha",
        [password.view],
        async (values) => {
          const result = await api("/api/admin/reauth", {
            method: "POST",
            body: values
          });

          password.control.value = "";
          notify(result.message);
        }
      )
    );

    const usersPanel = panel("Usuários");
    const usersList = el("div", { class: "feature-list" });

    const search = inputField(
      "Buscar pelo nome de usuário",
      "query",
      "search",
      { maxlength: 24 }
    );

    let query = "";
    let usersBefore: number | null = null;
    let usersNext: number | null = null;
    let usersRequest = 0;

    let reportsBefore: number | null = null;
    let reportsNext: number | null = null;
    let reportsRequest = 0;

    const reportsPanel = panel("Denúncias abertas");
    const reportsList = el("div", { class: "feature-list" });

    const usersNextButton = action("Próxima página", async () => {
      usersBefore = usersNext;
      await loadUsers();
    });

    const reportsNextButton = action("Próxima página", async () => {
      reportsBefore = reportsNext;
      await loadReports();
    });

    setDisabled(usersNextButton, true);
    setDisabled(reportsNextButton, true);

    usersPanel.append(
      createForm(
        "Buscar",
        [search.view],
        async (values) => {
          query = values.query.trim();
          usersBefore = null;
          await loadUsers();
        }
      ),
      usersList,
      el(
        "div",
        { class: "actions" },
        action("Primeira página", async () => {
          usersBefore = null;
          await loadUsers();
        }),
        usersNextButton
      )
    );

    reportsPanel.append(
      reportsList,
      el(
        "div",
        { class: "actions" },
        action("Primeira página", async () => {
          reportsBefore = null;
          await loadReports();
        }),
        reportsNextButton
      )
    );

    content.append(
      overview,
      security,
      el(
        "div",
        { class: "actions" },
        action("Atualizar painel", refreshAll)
      ),
      el(
        "div",
        { class: "feature-admin-grid" },
        usersPanel,
        reportsPanel
      )
    );

    function renderOverview(data: Overview) {
      const titles = {
        users: "Usuários",
        pendingProfiles: "Perfis em revisão",
        pendingMusic: "Músicas em revisão",
        reports: "Denúncias abertas",
        failedMail: "E-mails com falha",
        deletionJobs: "Exclusões pendentes"
      };

      metrics.replaceChildren(
        ...Object.entries(titles).map(([key, title]) =>
          el(
            "div",
            { class: "feature-stat" },
            el("strong", {}, data.counts[key]),
            el("span", {}, title)
          )
        )
      );

      queues.replaceChildren();

      if (data.deletions.length) {
        const list = el("div", { class: "feature-list" });

        data.deletions.forEach((job) => {
          list.append(
            el(
              "p",
              { class: "hint" },
              `@${job.username}: ${job.attempts} tentativa(s). `,
              job.last_error
                ? `Última falha: ${job.last_error}.`
                : "Aguardando processamento."
            )
          );
        });

        queues.append(
          el(
            "details",
            {},
            el("summary", {}, "Exclusões pendentes"),
            list
          )
        );
      }

      const history = el("div", { class: "feature-list" });

      data.audit.forEach((entry) => {
        history.append(
          el(
            "article",
            { class: "feature-list-item" },
            el(
              "strong",
              {},
              `${entry.action} — @${entry.target || "conta removida"}`
            ),
            el(
              "p",
              { class: "hint" },
              `${date(entry.created_at)} · ${entry.actor || "terminal"}`
            ),
            entry.reason
              ? el("p", { class: "hint" }, entry.reason)
              : null
          )
        );
      });

      if (!data.audit.length) {
        history.append(el("p", { class: "hint" }, "Nenhuma ação registrada."));
      }

      queues.append(
        el(
          "details",
          {},
          el("summary", {}, "Atividade administrativa recente"),
          history
        )
      );
    }

    async function loadUsers() {
      const request = ++usersRequest;
      const params = new URLSearchParams({ q: query });

      if (usersBefore) params.set("before", String(usersBefore));

      const data = await api(`/api/admin/users?${params}`);

      if (request !== usersRequest) return;

      usersNext = data.next;
      setDisabled(usersNextButton, !usersNext);

      usersList.replaceChildren();

      if (!data.items.length) {
        usersList.append(
          el("p", { class: "hint" }, "Nenhum usuário encontrado.")
        );
      }

      data.items.forEach((user) => {
        usersList.append(
          el(
            "article",
            { class: "feature-list-item" },
            el("strong", {}, `@${user.username}`),
            el(
              "p",
              { class: "hint" },
              `Perfil: ${label(user.review)}. `,
              user.music_state
                ? `Música: ${label(user.music_state)}. `
                : "",
              user.blocked ? "Publicação suspensa. " : "",
              user.deleting ? "Exclusão em andamento." : ""
            ),
            action("Revisar", async () => openReview(user.id))
          )
        );
      });
    }

    async function loadReports() {
      const request = ++reportsRequest;
      const params = new URLSearchParams();

      if (reportsBefore) {
        params.set("before", String(reportsBefore));
      }

      const data = await api(`/api/admin/reports?${params}`);

      if (request !== reportsRequest) return;

      reportsNext = data.next;
      setDisabled(reportsNextButton, !reportsNext);

      reportsList.replaceChildren();

      if (!data.items.length) {
        reportsList.append(
          el("p", { class: "hint" }, "Nenhuma denúncia aberta.")
        );
      }

      data.items.forEach((report) => {
        reportsList.append(
          el(
            "article",
            { class: "feature-list-item" },
            el(
              "strong",
              {},
              `@${report.username} · ${label(report.category)}`
            ),
            el("p", { class: "feature-preserve" }, report.reason),
            el("p", { class: "hint" }, date(report.created_at)),
            el(
              "div",
              { class: "actions" },
              action("Ver conta", async () => openReview(report.target_id)),
              action("Marcar resolvida", async () => {
                await api(`/api/admin/reports/${report.id}/resolve`, {
                  method: "POST"
                });

                await refreshAll();
                notify("Denúncia marcada como resolvida.");
              })
            )
          )
        );
      });
    }

    async function openReview(id: number) {
      const data = await api(`/api/admin/users/${id}`);
      const account = data.account;

      const window = modal(`Revisar @${account.username}`, true);
      const preview = profileCard(data.profile, true);

      const reason = areaField(
        "Motivo ou observação",
        "reason",
        500
      );

      const controls = el("div", {
        class: "feature-stack"
      });

      controls.append(
        el(
          "p",
          { class: "hint" },
          `Perfil: ${label(account.review)} · Revisão ${account.revision}. `,
          account.email ? "E-mail confirmado." : "E-mail não confirmado."
        ),
        el(
          "p",
          { class: "hint" },
          "Aprovar o perfil não aprova a música automaticamente. ",
          "Suspender a publicação não cancela a assinatura."
        )
      );

      if (account.reviewReason) {
        controls.append(
          el("p", { class: "hint" }, account.reviewReason)
        );
      }

      if (data.profile.links.length) {
        const links = el("div", { class: "feature-list" });

        data.profile.links.forEach((link) => {
          links.append(
            el(
              "a",
              {
                href: link.url,
                target: "_blank",
                rel: "noopener noreferrer",
                class: "feature-link-address"
              },
              `${link.title}: ${link.url}`
            )
          );
        });

        controls.append(
          el(
            "details",
            {},
            el("summary", {}, "Inspecionar endereços dos links"),
            links
          )
        );
      }

      if (account.music) {
        controls.append(
          el(
            "p",
            { class: "hint" },
            `Música: ${account.music.title} — ${label(account.music.state)}`
          )
        );

        if (account.music.reason) {
          controls.append(
            el("p", { class: "hint" }, account.music.reason)
          );
        }

        if (account.music.url) {
          controls.append(
            audioPlayer(account.music.url, account.music.title)
          );
        }
      }

      controls.append(reason.view);

      function moderationButton(text: string, actionName: string) {
        const button = action(text, async () => {
          const destructive =
            actionName === "suspend" ||
            actionName === "reject_music";

          if (destructive) {
            const question = actionName === "suspend"
              ? "Suspender a publicação? A assinatura continuará sendo gerenciada separadamente."
              : "Rejeitar e remover o arquivo de áudio? O usuário precisará enviar outra música.";

            if (!windowConfirm(question)) return;
          }

          await api(`/api/admin/users/${account.id}/action`, {
            method: "POST",
            body: {
              key: account.key,
              action: actionName,
              revision: account.revision,
              musicId: account.music?.id || null,
              reason: reason.control.value
            }
          });

          window.dialog.close();
          await refreshAll();

          notify("Ação administrativa aplicada.");
        });

        setDisabled(button, account.deleting);
        return button;
      }

      const profileActions = el(
        "div",
        { class: "actions" },
        moderationButton("Aprovar perfil", "approve"),
        moderationButton("Rejeitar perfil", "reject"),
        moderationButton(
          account.blocked ? "Restaurar publicação" : "Suspender publicação",
          account.blocked ? "restore" : "suspend"
        )
      );

      controls.append(profileActions);

      if (account.music) {
        controls.append(
          el(
            "div",
            { class: "actions" },
            moderationButton("Aprovar música", "approve_music"),
            moderationButton("Rejeitar música", "reject_music")
          )
        );
      }

      if (account.deleting) {
        controls.append(
          el(
            "p",
            { class: "feature-error" },
            "Esta conta está sendo excluída. As ações de publicação foram bloqueadas."
          )
        );
      }

      window.content.append(
        el(
          "div",
          { class: "feature-review-grid" },
          el("div", { class: "feature-review-preview" }, preview),
          controls
        )
      );

      window.open();
    }

    // Mantém o acesso ao confirm global, mesmo dentro de funções
    // que usam uma variável local chamada window para a janela modal.
    function windowConfirm(message: string) {
      return globalThis.confirm(message);
    }

    async function refreshAll() {
      const [data] = await Promise.all([
        api("/api/admin/overview"),
        loadUsers(),
        loadReports()
      ]);

      renderOverview(data);
    }

    renderOverview(initial);

    await Promise.all([
      loadUsers(),
      loadReports()
    ]);
  }

  async function route(path: string) {
    if (path === "/conta/recuperar") {
      recover();
      return true;
    }

    if (path === "/conta/redefinir") {
      tokenPage("reset");
      return true;
    }

    if (path === "/conta/verificar") {
      tokenPage("verify");
      return true;
    }

    if (path === "/conta/configuracoes") {
      if (!needLogin()) await settings();
      return true;
    }

    if (path === "/admin") {
      if (!needLogin()) await admin();
      return true;
    }

    return false;
  }

  return {
    init,
    route,
    dashboard,
    decorateAuth,
    decorateProfile
  };
};