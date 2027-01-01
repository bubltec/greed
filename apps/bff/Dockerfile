# dist/lambda.js is a self-contained esbuild bundle (scripts/build-lambda.mjs);
# run `pnpm --filter @greed/bff build` before this image builds. Node 26
# everywhere. Dated stable tag: bump it to pick up Node and OS patches.
FROM public.ecr.aws/lambda/nodejs:26.2026.12.17.23

COPY dist/lambda.js dist/lambda.js.map ${LAMBDA_TASK_ROOT}/

CMD ["lambda.handler"]
