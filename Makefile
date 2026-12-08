# Convenience commands. See README.md for details.
.PHONY: up down logs test test-backend test-mobile admin-build apk bundle

up:            ## start PostGIS + API + admin panel
	docker compose up -d --build
down:
	docker compose down
logs:
	docker compose logs -f api

test: test-backend test-mobile
test-backend:  ## needs PostgreSQL+PostGIS (TEST_DATABASE_URL)
	cd backend && pytest
test-mobile:
	cd mobile && npm test && npx tsc --noEmit

admin-build:
	cd admin && npm install && npm run build

bundle:        ## refresh the offline pilot-zone package shipped inside the app
	cd backend && python -m app.scripts.export_bundle --out ../mobile/assets/data/region-bundle.json

apk:           ## standalone release APK (debug-signed) -> mobile/android/app/build/outputs/apk/release/
	cd mobile && npm install && npx expo prebuild -p android --no-install && cd android && ./gradlew assembleRelease
