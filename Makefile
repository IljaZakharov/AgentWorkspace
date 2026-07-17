.PHONY: all test test-ci test-backend test-app coverage build lint check-deploy r2-real

all: lint test-ci coverage

test: test-ci

test-ci: test-backend test-app build

test-backend:
	npm run test:all

test-app:
	npm run app:test

coverage:
	npm run coverage

build:
	npm run app:build

lint:
	npm run app:lint

check-deploy:
	npm run check:deploy

r2-real:
	npm run test:r2:real
