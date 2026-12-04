import { createFeatures } from "./features.js";
import { caught, element, formValues, type Api, type ApiOptions, type Attributes, type Profile, type Session } from "./contracts.js";

function $<E extends HTMLElement = HTMLElement>(selector: string, parent: ParentNode = document): E {
  const node = parent.querySelector<E>(selector);
  if (!node) throw new Error("Elemento ausente: " + selector);
  return node;
}

const app = $("#app");
const notice = $("#notice");
const navigation = $("#navigation");

let session: Session = { user: null, csrf: null };
let linkCounter = 0;
const api: Api = request;

const extras = createFeatures({
    api,
    element,
    notify,
    getSession: () => session,
    setSession: (value) => {
        session = value;
    },
    renderNavigation,
    profileCard
});

function notify(message = "", isError = false) {
    notice.textContent = message;
    notice.dataset.error = String(isError);
    notice.hidden = !message;
}

async function request(path: string, options: ApiOptions = {}) {
    const method = options.method || "GET";

    const headers: Record<string,string> = {
        Accept: "application/json"
    };

    let body;

    if (!["GET", "HEAD"].includes(method)) {
        headers["X-App-Request"] = "chapa";

        if (session.csrf) {
            headers["X-CSRF-Token"] = session.csrf;
        }
    }

    if (options.raw) {
        headers["Content-Type"] =
            options.body.type || "application/octet-stream";

        body = options.body;
    } else if (options.body !== undefined) {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(options.body);
    }

    let response;

    try {
        response = await fetch(path, {
            method,
            headers,
            body,
            credentials: "same-origin"
        });
    } catch {
        throw new Error(
            "Não foi possível acessar o servidor. Verifique sua conexão."
        );
    }

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        const error = new Error(data.error || "Não foi possível concluir.");
        Object.assign(error, { status: response.status });
        throw error;
    }

    return data;
}

function bindForm(form: HTMLFormElement, task: (values: Record<string,string>) => Promise<void>) {
    form.addEventListener("submit", async (event) => {
        event.preventDefault();

        if (!form.reportValidity()) return;

        const values = formValues(form);
        const fieldset = $<HTMLFieldSetElement>("fieldset", form);

        notify();
        fieldset.disabled = true;

        try {
            await task(values);
        } catch (cause) {
        const error = caught(cause);
            notify(error.message, true);
        } finally {
            fieldset.disabled = false;
        }
    });
}

function safeURL(value: string) {
    try {
        const url = new URL(value);

        if (
            ["http:", "https:"].includes(url.protocol) &&
            !url.username &&
            !url.password
        ) {
            return url;
        }
    } catch {
        return null;
    }

    return null;
}

async function copyText(value: string) {
    try {
        if (!navigator.clipboard?.writeText) {
            throw new Error("Clipboard indisponível.");
        }

        await navigator.clipboard.writeText(value);
        notify("Link copiado.");
    } catch {
        window.prompt("Copie seu link:", value);
    }
}

function renderNavigation() {
    navigation.replaceChildren();

    if (!session.user) {
        navigation.append(
            element("a", {
                href: "/entrar",
                class: "button ghost"
            }, "Entrar"),

            element("a", {
                href: "/cadastro",
                class: "button primary"
            }, "Criar perfil")
        );

        return;
    }

    const logout = element(
        "button",
        { type: "button", class: "ghost" },
        "Sair"
    );

    logout.addEventListener("click", async () => {
        logout.disabled = true;

        try {
            await api("/api/auth/logout", { method: "POST" });
            location.assign("/");
        } catch (cause) {
        const error = caught(cause);
            if (error.status === 401) {
                location.assign("/entrar");
                return;
            }

            notify(error.message, true);
            logout.disabled = false;
        }
    });

    navigation.append(
        element("a", {
            href: "/painel",
            class: "button"
        }, "Meu painel"),

        logout
    );
}

function profileCard(profile: Profile, preview = false) {
    const theme = ["violet", "cyan", "rose"].includes(profile.theme)
        ? profile.theme
        : "violet";

    const card = element("article", {
        class: `profile-card theme-${theme}`
    });

    const banner = element(
        "div",
        { class: "profile-banner", "aria-hidden": "true" },
        "✦ SEU CANTINHO NA INTERNET"
    );

    const body = element("div", { class: "profile-body" });

    const initials = Array.from(
        profile.displayName || profile.username
    ).slice(0, 2).join("").toUpperCase();

    const avatar = element("div", {
        class: "avatar",
        "aria-hidden": "true"
    });

    if (profile.avatarUrl?.startsWith("/media/")) {
        const image = element("img", {
            src: profile.avatarUrl,
            alt: "",
            width: 256,
            height: 256
        });

        image.addEventListener("error", () => {
            avatar.replaceChildren(document.createTextNode(initials));
        }, { once: true });

        avatar.append(image);
    } else {
        avatar.textContent = initials;
    }

    const name = element(
        preview ? "h2" : "h1",
        { class: "profile-name", tabindex: "-1" },
        profile.displayName || profile.username
    );

    body.append(
        avatar,
        name,
        element(
            "p",
            { class: "profile-handle" },
            `@${profile.username}`
        )
    );

    if (profile.bio) {
        body.append(element("p", {
            class: "profile-bio"
        }, profile.bio));
    }

    if (profile.location) {
        body.append(element(
            "p",
            { class: "profile-location" },
            `⌖ ${profile.location}`
        ));
    }

    const links = element(
        preview ? "div" : "nav",
        {
            class: "profile-links",
            "aria-label": "Links do perfil"
        }
    );

    for (const link of profile.links || []) {
        const url = safeURL(link.url);
        if (!url) continue;

        const attributes: Attributes = {
            class: "profile-link"
        };

        if (!preview) {
            attributes.href = url.href;
            attributes.target = "_blank";
            attributes.rel = "noopener noreferrer nofollow ugc";
            attributes["aria-label"] =
                `${link.title} — abre em uma nova aba`;
        }

        const row = element(
            preview ? "div" : "a",
            attributes,

            element(
                "span",
                {},
                element("strong", {}, link.title || "Meu link"),
                element("small", {}, url.hostname)
            ),

            element(
                "span",
                { "aria-hidden": "true" },
                "↗"
            )
        );

        links.append(row);
    }

    body.append(links);

    body.append(
        element(
            "p",
            { class: "profile-credit" },
            "feito com ",
            element("a", { href: "/" }, "chapa")
        )
    );

    card.append(banner, body);

    extras.decorateProfile(card, profile, preview);

    return card;
}

function renderHome() {
    document.title = "chapa";

    app.innerHTML = `
    <section class="hero">
      <div>
        <p class="eyebrow">Sua presença, do seu jeito</p>

        <h1>
          Seu mundo.<br>
          <span>Um link.</span>
        </h1>

        <p class="lead">
          Reúna seus projetos, redes e ideias em uma página que é a sua
          cara. Escolha seu nome e crie seu próprio espaço.
        </p>

        <div class="actions">
          <a href="/cadastro" class="button primary">Criar meu perfil ↗</a>
          <a href="/entrar" class="button">Já tenho uma conta</a>
        </div>

        <p class="hero-note">
          Perfil público • Avatar personalizado • Temas • Seus links
        </p>
      </div>

      <div>
        <p class="preview-label">Prévia ilustrativa</p>
        <div id="demo-profile"></div>
      </div>
    </section>
  `;

    $("#demo-profile").append(profileCard({
        username: "seunome",
        displayName: "Seu nome",
        bio: "criando coisas depois da meia-noite.",
        location: "em algum lugar da internet",
        theme: "violet",
        avatarUrl: "",
        links: [
            { title: "Meu portfólio", url: "https://example.com/portfolio" },
            { title: "Meus projetos", url: "https://example.com/projetos" },
            { title: "Vamos conversar", url: "https://example.com/contato" }
        ]
    }, true));

    if (session.user) {
        $<HTMLAnchorElement>(".hero .primary").href = "/painel";
        $<HTMLAnchorElement>(".hero .primary").textContent = "Abrir meu painel ↗";
    }
}

function renderAuth(register: boolean) {
    document.title = register
        ? "Criar conta / chapa"
        : "Entrar / chapa";

    app.innerHTML = `
    <section class="panel auth-panel">
      <p class="eyebrow">${register ? "Seu espaço começa aqui" : "Bom te ver de novo"}</p>

      <h1>${register ? "Crie seu perfil." : "Entre na sua conta."}</h1>

      <p class="muted">
        ${register
            ? "Escolha seu endereço. O nome de usuário não poderá ser alterado nesta versão."
            : "Seu perfil continua exatamente onde você deixou."}
      </p>

      <form id="auth-form">
        <fieldset>
          <label>
            Nome de usuário
            <input
              name="username"
              type="text"
              minlength="3"
              maxlength="24"
              pattern="[A-Za-z0-9][A-Za-z0-9_]{2,23}"
              autocomplete="username"
              autocapitalize="none"
              spellcheck="false"
              placeholder="seunome"
              required
            >
          </label>

          <p class="hint">
            De 3 a 24 caracteres. Letras, números e _. Não comece com _.
          </p>

          <label>
            Senha
            <input
              name="password"
              type="password"
              minlength="12"
              maxlength="128"
              autocomplete="${register ? "new-password" : "current-password"}"
              required
            >
          </label>

          ${register ? `
            <label>
              Confirme a senha
              <input
                name="confirmPassword"
                type="password"
                minlength="12"
                maxlength="128"
                autocomplete="new-password"
                required
              >
            </label>

            <p class="hint">
              Use pelo menos 12 caracteres e guarde sua senha.
              Confirme seu e-mail nas configurações para recuperar sua conta.
            </p>
          ` : ""}

          <button class="primary full form-submit" type="submit">
            ${register ? "Criar minha conta" : "Entrar"}
          </button>
        </fieldset>
      </form>

      <p class="auth-switch">
        ${register
            ? 'Já tem conta? <a href="/entrar">Entrar</a>'
            : 'Ainda não tem conta? <a href="/cadastro">Criar perfil</a>'}
      </p>
    </section>
  `;

    bindForm($<HTMLFormElement>("#auth-form"), async (values) => {
        if (register && values.password !== values.confirmPassword) {
            throw new Error("As senhas não coincidem.");
        }

        await api(`/api/auth/${register ? "register" : "login"}`, {
            method: "POST",
            body: {
                username: values.username,
                password: values.password
            }
        });

        location.assign(
            register ? "/conta/configuracoes" : "/painel"
        );
    });
}

function renderMissing(message = "Esse perfil ainda não existe.") {
    document.title = "Página não encontrada / chapa";

    app.replaceChildren(
        element(
            "section",
            { class: "panel empty-state" },
            element("p", { class: "eyebrow" }, "Nada por aqui"),
            element("h1", {}, "Perfil não encontrado."),
            element("p", {}, message),
            element(
                "a",
                { href: "/", class: "button primary" },
                "Voltar ao início"
            )
        )
    );
}

async function renderPublicProfile(username: string) {
    let profile;

    try {
        profile = await api(`/api/profiles/${encodeURIComponent(username)}`);
    } catch (cause) {
        const error = caught(cause);
        if (error.status === 404) {
            renderMissing();
            return;
        }

        throw error;
    }

    document.title = `${profile.displayName} / chapa`;

    $<HTMLMetaElement>('meta[name="description"]').content =
        profile.bio || `Conheça o perfil de ${profile.displayName}.`;

    const container = element("section", {
        class: "public-profile"
    });

    const card = profileCard(profile);

    const copy = element(
        "button",
        { type: "button" },
        "Copiar link"
    );

    copy.addEventListener("click", () => {
        void copyText(`${location.origin}/${profile.username}`);
    });

    const actions = element(
        "div",
        { class: "actions" },
        copy,
        element(
            "a",
            {
                href: session.user ? "/painel" : "/cadastro",
                class: "button ghost"
            },
            session.user ? "Meu painel" : "Criar meu perfil"
        )
    );

    container.append(card, actions);
    app.replaceChildren(container);

    const gate = element("dialog", {
        class: "gate",
        "aria-labelledby": "gate-title"
    });

    const enter = element(
        "button",
        { type: "button", class: "primary", autofocus: true },
        "Entrar no perfil ↗"
    );

    gate.append(
        element("p", { class: "eyebrow" }, "Bem-vindo ao universo de"),
        element("h2", { id: "gate-title" }, profile.displayName),
        element("p", { class: "muted" }, "Pode ficar um pouco."),
        enter
    );

    enter.addEventListener("click", () => gate.close());

    gate.addEventListener("close", () => {
        $(".profile-name", card).focus({ preventScroll: true });
        gate.remove();
    }, { once: true });

    app.append(gate);
    gate.showModal();
}

async function renderDashboard() {
    let profile = await api("/api/me");

    document.title = "Meu painel / chapa";

    app.innerHTML = `
    <div class="dashboard">
      <div class="editor-column">
        <header class="editor-heading">
          <p class="eyebrow">Seu painel</p>
          <h1>Faça do seu jeito.</h1>

          <p class="muted">
            As alterações salvas aparecem no seu perfil público.
          </p>

          <div class="share-row">
            <input
              id="public-url"
              type="text"
              readonly
              aria-label="Endereço público do perfil"
            >
            <button id="copy-profile" type="button">Copiar</button>
          </div>

          <a
            id="view-profile"
            class="button"
            target="_blank"
            rel="noopener noreferrer"
          >
            Ver perfil público ↗
          </a>
        </header>

        <section class="panel">
          <h2>Perfil</h2>

          <form id="profile-form">
            <fieldset>
              <label>
                Nome de exibição
                <input
                  id="display-name"
                  name="displayName"
                  type="text"
                  maxlength="40"
                  required
                >
              </label>

              <label>
                Bio
                <textarea
                  id="bio"
                  name="bio"
                  maxlength="160"
                  rows="3"
                ></textarea>
              </label>

              <label>
                Localização ou detalhe
                <input
                  id="profile-location"
                  name="location"
                  type="text"
                  maxlength="60"
                  placeholder="em algum lugar da internet"
                >
              </label>

              <label>
                Tema
                <select id="theme" name="theme">
                  <option value="violet">Violeta noturno</option>
                  <option value="cyan">Aurora ciano</option>
                  <option value="rose">Rosa lunar</option>
                </select>
              </label>

              <div class="section-heading">
                <h3>Seus links</h3>
                <button id="add-link" type="button">+ Adicionar</button>
              </div>

              <p class="hint">
                Até oito links. A ordem abaixo é a ordem no perfil.
                Use endereços completos, começando com https://.
              </p>

              <div id="link-fields" class="link-fields"></div>

              <button class="primary full form-submit" type="submit">
                Salvar alterações
              </button>
            </fieldset>
          </form>
        </section>

        <section class="panel">
          <h2>Foto do perfil</h2>

          <p class="hint">
            JPG, PNG ou WebP estático. Até 2 MB e 16 megapixels.
            A foto será recortada em um quadrado.
          </p>

          <form id="avatar-form">
            <fieldset>
              <label>
                Escolher imagem
                <input
                  id="avatar-file"
                  name="avatar"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  required
                >
              </label>

              <div class="actions form-submit">
                <button class="primary" type="submit">
                  Publicar foto
                </button>

                <button id="remove-avatar" type="button">
                  Remover foto
                </button>
              </div>
            </fieldset>
          </form>
        </section>

        <section class="panel">
          <h2>Segurança</h2>

          <p class="hint">
            Alterar a senha encerra as outras sessões da sua conta.
          </p>

          <form id="password-form">
            <fieldset>
              <label>
                Senha atual
                <input
                  name="currentPassword"
                  type="password"
                  minlength="12"
                  maxlength="128"
                  autocomplete="current-password"
                  required
                >
              </label>

              <label>
                Nova senha
                <input
                  name="newPassword"
                  type="password"
                  minlength="12"
                  maxlength="128"
                  autocomplete="new-password"
                  required
                >
              </label>

              <label>
                Confirme a nova senha
                <input
                  name="confirmation"
                  type="password"
                  minlength="12"
                  maxlength="128"
                  autocomplete="new-password"
                  required
                >
              </label>

              <button class="full form-submit" type="submit">
                Alterar senha
              </button>
            </fieldset>
          </form>
        </section>
      </div>

      <aside class="preview-column" aria-label="Prévia do perfil">
        <p class="preview-label">
          Prévia • salve para publicar
        </p>

        <div id="profile-preview"></div>
      </aside>
    </div>
  `;

    const publicURL = `${location.origin}/${profile.username}`;

    $<HTMLInputElement>("#public-url").value = publicURL;
    $<HTMLAnchorElement>("#view-profile").href = `/${profile.username}`;

    $("#copy-profile").addEventListener("click", () => {
        void copyText(publicURL);
    });

    $<HTMLInputElement>("#display-name").value = profile.displayName;
    $<HTMLTextAreaElement>("#bio").value = profile.bio;
    $<HTMLInputElement>("#profile-location").value = profile.location;
    $<HTMLSelectElement>("#theme").value = profile.theme;

    const linkFields = $("#link-fields");
    const addButton = $<HTMLButtonElement>("#add-link");

    function draft() {
        return {
            displayName: $<HTMLInputElement>("#display-name").value.trim(),
            bio: $<HTMLTextAreaElement>("#bio").value.trim(),
            location: $<HTMLInputElement>("#profile-location").value.trim(),
            theme: $<HTMLSelectElement>("#theme").value,

            links: [...linkFields.querySelectorAll(".link-row")].map((row) => ({
                title: $<HTMLInputElement>('[data-field="title"]', row).value.trim(),
                url: $<HTMLInputElement>('[data-field="url"]', row).value.trim()
            }))
        };
    }

    function refreshPreview() {
        $("#profile-preview").replaceChildren(
            profileCard({ ...profile, ...draft() }, true)
        );

        addButton.disabled = linkFields.children.length >= 8;
    }

    function addLink(link = { title: "", url: "" }) {
        if (linkFields.children.length >= 8) return;

        linkCounter += 1;

        const titleId = `link-title-${linkCounter}`;
        const urlId = `link-url-${linkCounter}`;

        const titleInput = element("input", {
            id: titleId,
            type: "text",
            maxlength: 40,
            required: true,
            "data-field": "title"
        });

        const urlInput = element("input", {
            id: urlId,
            type: "url",
            maxlength: 2048,
            placeholder: "https://",
            required: true,
            "data-field": "url"
        });

        titleInput.value = link.title;
        urlInput.value = link.url;

        const remove = element(
            "button",
            { type: "button" },
            "Remover link"
        );

        const row = element(
            "div",
            { class: "link-row" },

            element(
                "label",
                { for: titleId },
                "Título",
                titleInput
            ),

            element(
                "label",
                { for: urlId },
                "Endereço",
                urlInput
            ),

            remove
        );

        remove.addEventListener("click", () => {
            row.remove();
            refreshPreview();
        });

        linkFields.append(row);
        refreshPreview();
    }

    profile.links.forEach(addLink);

    addButton.addEventListener("click", () => {
        addLink();

        const lastRow = linkFields.lastElementChild;
        if (lastRow) $("input", lastRow).focus();
    });

    $<HTMLFormElement>("#profile-form").addEventListener("input", refreshPreview);
    $<HTMLSelectElement>("#theme").addEventListener("change", refreshPreview);
    bindForm($<HTMLFormElement>("#profile-form"), async () => {
        profile = await api("/api/me", {
            method: "PUT",
            body: draft()
        });

        refreshPreview();
        await extras.dashboard();

        notify("Alterações salvas. Seu perfil foi enviado para revisão.");
    });

    bindForm($<HTMLFormElement>("#avatar-form"), async () => {
        const file = $<HTMLInputElement>("#avatar-file").files?.[0];

        if (!file) {
            throw new Error("Escolha uma imagem.");
        }

        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
            throw new Error("Escolha uma imagem JPG, PNG ou WebP.");
        }

        if (file.size > 2 * 1024 * 1024) {
            throw new Error("A imagem deve ter no máximo 2 MB.");
        }

        profile = await api("/api/me/avatar", {
            method: "PUT",
            raw: true,
            body: file
        });
        $<HTMLFormElement>("#avatar-form").reset();

        refreshPreview();
        await extras.dashboard();

        notify("Foto salva. Seu perfil foi enviado para revisão.");
    });

    $("#remove-avatar").addEventListener("click", async () => {
        const fieldset = $<HTMLFieldSetElement>("#avatar-form fieldset");
        fieldset.disabled = true;
        notify();

        try {
            profile = await api("/api/me/avatar", {
                method: "DELETE"
            });
            $<HTMLFormElement>("#avatar-form").reset();

            refreshPreview();
            await extras.dashboard();

            notify("Foto removida. Seu perfil foi enviado para revisão.");
        } catch (cause) {
        const error = caught(cause);
            notify(error.message, true);
        } finally {
            fieldset.disabled = false;
        }
    });

    bindForm($<HTMLFormElement>("#password-form"), async (values) => {
        if (values.newPassword !== values.confirmation) {
            throw new Error("As novas senhas não coincidem.");
        }

        session = await api("/api/me/password", {
            method: "PUT",
            body: {
                currentPassword: values.currentPassword,
                newPassword: values.newPassword
            }
        });

        $<HTMLFormElement>("#password-form").reset();

        notify(
            "Senha alterada. As outras sessões da conta foram encerradas."
        );
    });

    refreshPreview();
}

async function start() {
  const path = location.pathname.replace(/\/+$/, "") || "/";

  try {
    session = await api("/api/session");

    renderNavigation();
    await extras.init();

    if (await extras.route(path)) return;

    if (path === "/") {
      renderHome();
      return;
    }

    if (path === "/cadastro" || path === "/entrar") {
      if (session.user) {
        location.replace("/painel");
        return;
      }

      const register = path === "/cadastro";

      renderAuth(register);
      extras.decorateAuth(register);

      return;
    }

    if (path === "/painel") {
      if (!session.user) {
        location.replace("/entrar");
        return;
      }

      await renderDashboard();
      await extras.dashboard();

      return;
    }

    const username = path.slice(1).toLowerCase();

    if (/^[a-z0-9][a-z0-9_]{2,23}$/.test(username)) {
      await renderPublicProfile(username);
    } else {
      renderMissing();
    }
  } catch (cause) {
        const error = caught(cause);
    const privatePage = [
      "/painel",
      "/admin",
      "/conta/configuracoes"
    ].includes(path);

    if (error.status === 401 && privatePage) {
      location.replace("/entrar");
      return;
    }

    app.replaceChildren(
      element(
        "section",
        { class: "panel empty-state" },
        element("h1", {}, "Não foi possível carregar."),
        element("p", {}, error.message),
        element(
          "a",
          {
            href: location.pathname + location.search,
            class: "button"
          },
          "Tentar novamente"
        )
      )
    );
  } finally {
    app.setAttribute("aria-busy", "false");
  }
}

void start();