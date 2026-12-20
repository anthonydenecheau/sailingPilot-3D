# vr3D dans Docker.
#   make demarrer   construit l'image et lance l'appli sur http://localhost:$(PORT)
#   make arreter    arrête et supprime le conteneur
#   make logs       suit les journaux du conteneur
#   make dev        serveur de développement Vite (rechargement à chaud) dans un conteneur

IMAGE    ?= vr3d
NAME     ?= vr3d
PORT     ?= 8080
DEV_PORT ?= 5174

.DEFAULT_GOAL := aide
.PHONY: aide image demarrer arreter redemarrer logs dev

aide: ## Liste des commandes
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-11s %s\n", $$1, $$2}'

image: ## Construit l'image Docker
	docker build -t $(IMAGE) .

demarrer: image ## Construit et démarre l'appli (port 8080, ou PORT=...)
	@docker rm -f $(NAME) >/dev/null 2>&1 || true
	docker run -d --name $(NAME) --restart unless-stopped -p $(PORT):80 $(IMAGE)
	@echo "vr3D démarré : http://localhost:$(PORT)"

arreter: ## Arrête et supprime le conteneur
	@docker rm -f $(NAME) >/dev/null 2>&1 && echo "vr3D arrêté" || echo "vr3D n'était pas démarré"

redemarrer: arreter demarrer ## Reconstruit et redémarre

logs: ## Suit les journaux du conteneur
	docker logs -f $(NAME)

dev: ## Serveur Vite à chaud dans un conteneur (port 5174, ou DEV_PORT=...)
	docker run --rm -it --name $(NAME)-dev -p $(DEV_PORT):5173 \
		-v "$(CURDIR)":/app -v $(NAME)-node-modules:/app/node_modules -w /app \
		node:24-alpine sh -c "npm ci && npx vite --host 0.0.0.0 --port 5173 --strictPort"
