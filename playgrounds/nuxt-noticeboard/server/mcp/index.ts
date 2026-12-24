const origin = process.env.BOARD_ORIGIN;

export default defineMCPConfig({
  origin: { allow: origin ? [origin] : [] },
});
